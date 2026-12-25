import {createHash} from "node:crypto";
import {copyFile,lstat,mkdir,readFile,realpath,stat} from "node:fs/promises";
import path from "node:path";

export class AdapterError extends Error {
  constructor(code,message,details){super(message);this.name="AdapterError";this.code=code;this.details=details;}
}
export const canonicalJson=value=>Array.isArray(value)?"["+value.map(canonicalJson).join(",")+"]":
  value&&typeof value==="object"?"{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonicalJson(value[k])).join(",")+"}":JSON.stringify(value);
export const sha256=value=>createHash("sha256").update(typeof value==="string"||Buffer.isBuffer(value)?value:canonicalJson(value)).digest("hex");
const fileHash=async file=>{try{return sha256(await readFile(file));}catch(e){if(e.code==="ENOENT")return null;throw e;}};
const inside=(root,file)=>{const rel=path.relative(root,file);return rel===""||(rel!==".."&&!rel.startsWith(".."+path.sep)&&!path.isAbsolute(rel));};

export class CocosEngineImportAdapter {
  constructor({projectRoot,stagingRoot,projectRef,engineTarget,mcp,adapterVersion="0.1.0"}){
    this.projectRoot=path.resolve(projectRoot);this.assetRoot=path.join(this.projectRoot,"assets");
    this.stagingRoot=path.resolve(stagingRoot);this.projectRef=projectRef;this.engineTarget=engineTarget;
    this.mcp=mcp;this.adapterVersion=adapterVersion;this.tools=new Map();this.plans=new Map();
    this.operations=new Map();this.idempotency=new Map();this.bindings=new Map();
  }
  async discover(){
    if(!this.mcp.initialized)await this.mcp.initialize();
    const list=await this.mcp.listTools();this.tools=new Map(list.map(x=>[x.name,x]));const has=n=>this.tools.has(n);
    return {contractVersion:"0.1",adapterId:"com.ai-native-game-studio.cocos-engine-import",adapterVersion:this.adapterVersion,
      capabilitySchemaVersion:"0.1",kind:"engine-import",displayName:"Cocos 4 Engine Import Adapter",supportedAssetSchemas:[],
      operations:["discover","plan","apply","status","reconcile"],
      capabilities:{preview:true,events:{streaming:false,polling:true,replay:false,ordering:"per-operation"},
        cancellation:"unsupported",idempotency:"platform-managed",partialResults:true,determinism:"provider-dependent"},
      extensions:{engine:"COCOS",engineTarget:this.engineTarget,projectRef:this.projectRef,
        tools:list.map(x=>({name:x.name,description:x.description})),
        nativeCapabilities:{importAsset:has("assets-import-asset")?"available":"unavailable",
          refresh:has("assets-refresh")?"available":"unavailable",queryAssetInfo:has("assets-query-asset-info")?"available":"unavailable",
          queryAssetMeta:has("assets-query-asset-meta")?"available":"unavailable",reimportAsset:has("assets-reimport-asset")?"available":"unavailable",
          dependencyInspection:"unavailable-unless-tool-discovered"}}};
  }
  ready(){if(!this.mcp.initialized||!this.tools.size)throw new AdapterError("not_initialized","Run capability discovery first.");}
  async planImport({request,artifacts}){
    this.ready();
    if(request.projectRef!==this.projectRef)throw new AdapterError("project_mismatch","Project reference mismatch.");
    if(sha256(request.engineTarget)!==sha256(this.engineTarget))throw new AdapterError("engine_target_mismatch","Request Engine Target differs from the connected Project profile.");
    if(!Array.isArray(artifacts)||artifacts.length===0||artifacts.length!==request.artifactVersionRefs.length||new Set(request.artifactVersionRefs).size!==request.artifactVersionRefs.length)throw new AdapterError("invalid_request","Each unique ArtifactVersion requires exactly one staged representation.");
    const items=[];
    for(const artifact of artifacts){
      if(!request.artifactVersionRefs.includes(artifact.artifactVersionRef))throw new AdapterError("invalid_request","Unexpected ArtifactVersion.");
      const source=await this.resolveSource(artifact),target=this.resolveTarget(artifact.targetRelativePath);
      const state=await this.inspectTarget(target.absolute,target.relative),binding=this.bindings.get(target.relative)??null;
      const conflict=this.classify(request.updatePolicy,source.hash,state,binding);
      items.push({artifactVersionRef:artifact.artifactVersionRef,representationRef:artifact.representationRef??null,
        sourcePath:source.path,sourceDigest:source.hash,byteLength:source.size,targetRelativePath:target.relative,
        targetState:state,action:conflict?"conflict":state.exists&&state.digest===source.hash?"reuse":"import",conflict});
    }
    const workspaceSnapshot=sha256({projectRef:this.projectRef,engineTarget:this.engineTarget,
      items:items.map(x=>({targetRelativePath:x.targetRelativePath,targetState:x.targetState}))});
    const data={contractVersion:"0.1",projectRef:this.projectRef,engineTarget:this.engineTarget,requestId:request.requestId,
      idempotencyKey:request.idempotencyKey,updatePolicy:request.updatePolicy,importProfile:request.importProfile,
      workspaceSnapshot,items:items.map(({sourcePath,...x})=>x)};
    const planHash=sha256(data),plan={planRef:"cocos-import-plan:"+planHash.slice(0,24),planHash,...data,createdAt:new Date().toISOString()};
    this.plans.set(plan.planRef,{plan,items});return plan;
  }
  async apply({planRef,approval}){
    this.ready();const stored=this.plans.get(planRef);if(!stored)throw new AdapterError("source_missing","Unknown Plan.");
    const {plan,items}=stored;
    if(!approval?.actorRef||!approval.authorizationRef||approval.approvedPlanHash!==plan.planHash)
      throw new AdapterError("authorization_denied","Approval must bind actor, grant and exact Plan Hash.");
    const replace=plan.updatePolicy==="replace_with_approval"&&approval.allowReplace===true;
    const fingerprint=sha256({planHash:plan.planHash,actorRef:approval.actorRef,authorizationRef:approval.authorizationRef,replace});
    const previous=this.idempotency.get(plan.idempotencyKey);
    if(previous){if(previous.fingerprint!==fingerprint)throw new AdapterError("idempotency_conflict","Idempotency key reused with different input.");return structuredClone(this.operations.get(previous.operationRef));}
    if(await this.snapshot(items)!==plan.workspaceSnapshot)throw new AdapterError("stale_plan","Workspace changed after Preview.");
    const operationRef="cocos-import-operation:"+sha256({key:plan.idempotencyKey,fingerprint}).slice(0,24);
    const op={operationRef,requestId:plan.requestId,idempotencyKey:plan.idempotencyKey,planRef,planHash:plan.planHash,
      status:"running",actorRef:approval.actorRef,authorizationRef:approval.authorizationRef,createdAt:new Date().toISOString(),results:[]};
    this.operations.set(operationRef,op);this.idempotency.set(plan.idempotencyKey,{fingerprint,operationRef});
    for(const item of items){
      if(item.conflict&&!replace){op.results.push({artifactVersionRef:item.artifactVersionRef,targetRelativePath:item.targetRelativePath,status:"conflict"});continue;}
      try{
        if(item.action!=="reuse")await this.performImport(item);
        const binding=await this.createBinding(item,operationRef);
        op.results.push({artifactVersionRef:item.artifactVersionRef,targetRelativePath:item.targetRelativePath,status:item.action==="reuse"?"reused":"imported",binding});
      }catch(e){op.results.push({artifactVersionRef:item.artifactVersionRef,targetRelativePath:item.targetRelativePath,status:"unknown",error:{code:e.code??"external_error",message:e.message}});}
    }
    const statuses=op.results.map(x=>x.status);
    op.status=statuses.includes("unknown")?"unknown":statuses.includes("conflict")?"partially_completed":"completed";
    op.completedAt=new Date().toISOString();return structuredClone(op);
  }
  async reconcile(operationRef){
    const op=this.operations.get(operationRef);if(!op)throw new AdapterError("source_missing","Unknown Operation.");
    if(!["unknown","partially_completed"].includes(op.status))return structuredClone(op);
    const stored=this.plans.get(op.planRef);
    for(const result of op.results.filter(x=>x.status==="unknown")){
      const item=stored.items.find(x=>x.targetRelativePath===result.targetRelativePath),target=this.resolveTarget(item.targetRelativePath);
      if(await fileHash(target.absolute)!==item.sourceDigest)continue;
      try{result.binding=await this.createBinding(item,operationRef);result.status="reconciled";delete result.error;}catch{/* remain unknown until AssetDB identity can be read */}
    }
    const states=op.results.map(x=>x.status);
    op.status=states.includes("unknown")?"unknown":states.includes("conflict")?"partially_completed":"completed";
    op.reconciledAt=new Date().toISOString();return structuredClone(op);
  }
  getOperation(ref){const op=this.operations.get(ref);if(!op)throw new AdapterError("source_missing","Unknown Operation.");return structuredClone(op);}
  async resolveSource(artifact){
    if(!artifact.stagedFile||!artifact.sha256)throw new AdapterError("invalid_request","stagedFile and sha256 are required.");
    const root=await realpath(this.stagingRoot),file=await realpath(path.resolve(artifact.stagedFile));
    if(!inside(root,file))throw new AdapterError("path_forbidden","Source is outside Staging Root.");
    const info=await stat(file);if(!info.isFile())throw new AdapterError("invalid_request","Staged source must be a file.");
    const hash=await fileHash(file);if(hash!==artifact.sha256)throw new AdapterError("digest_mismatch","Staged source digest mismatch.");
    return {path:file,hash,size:info.size};
  }
  resolveTarget(relative){
    if(typeof relative!=="string"||!relative||path.isAbsolute(relative))throw new AdapterError("path_forbidden","Target must be relative.");
    const normalized=path.posix.normalize(relative.replaceAll("\\\\","/"));
    if(normalized==="."||normalized===".."||normalized.startsWith("../")||/^[a-zA-Z]:/.test(normalized)||
      normalized.split("/").some(x=>x.startsWith("."))||normalized.endsWith(".meta")||normalized.split("/").some(x=>["library",".cache",".git"].includes(x.toLowerCase())))
      throw new AdapterError("path_forbidden","Target contains a forbidden path segment.");
    const absolute=path.resolve(this.assetRoot,...normalized.split("/"));
    if(!inside(this.assetRoot,absolute))throw new AdapterError("path_forbidden","Target escapes assets directory.");
    return {relative:normalized,absolute};
  }
  async assertNoSymlinkEscape(absolute){
    const root=await realpath(this.assetRoot),relative=path.relative(this.assetRoot,absolute);let current=root;
    for(const segment of relative.split(path.sep).filter(Boolean)){current=path.join(current,segment);try{const info=await lstat(current);if(info.isSymbolicLink())throw new AdapterError("path_forbidden","Symlink path segments are not allowed inside the Cocos assets target.");}catch(e){if(e.code==="ENOENT")break;throw e;}}
  }
  async inspectTarget(absolute,relative){
    await this.assertNoSymlinkEscape(absolute);
    const state={digest:await fileHash(absolute),metaDigest:await fileHash(absolute+".meta"),assetInfoDigest:null,assetMetaDigest:null};
    state.exists=state.digest!==null;
    if(state.exists&&this.tools.has("assets-query-asset-info"))state.assetInfoDigest=sha256(await this.callPathTool("assets-query-asset-info",absolute));
    if(state.exists&&this.tools.has("assets-query-asset-meta"))state.assetMetaDigest=sha256(await this.callPathTool("assets-query-asset-meta",absolute));
    return state;
  }
  classify(policy,source,state,binding){
    if(!state.exists||state.digest===source)return null;
    if(policy==="create_only")return "target_exists";
    if(policy==="update_if_unchanged")return binding?.mappingState==="valid"&&binding.importedContentDigest===state.digest?null:"target_changed_since_last_import";
    if(policy==="replace_with_approval")return "replacement_requires_approval";
    throw new AdapterError("invalid_request","Unsupported update policy: "+policy);
  }
  async snapshot(items){
    const values=[];
    for(const item of items){const target=this.resolveTarget(item.targetRelativePath);values.push({targetRelativePath:item.targetRelativePath,targetState:await this.inspectTarget(target.absolute,target.relative)});}
    return sha256({projectRef:this.projectRef,engineTarget:this.engineTarget,items:values});
  }
  async performImport(item){
    const target=this.resolveTarget(item.targetRelativePath);await this.assertNoSymlinkEscape(target.absolute);await mkdir(path.dirname(target.absolute),{recursive:true});
    if(this.tools.has("assets-import-asset")){
      const tool=this.tools.get("assets-import-asset");
      await this.mcp.callTool(tool.name,mapArgs(tool,{source:item.sourcePath,target:target.absolute,options:{}}));return;
    }
    await copyFile(item.sourcePath,target.absolute);
    if(!this.tools.has("assets-refresh"))throw new AdapterError("capability_mismatch","No Cocos import or refresh tool; copy is not treated as an import.");
    const tool=this.tools.get("assets-refresh");
    await this.mcp.callTool(tool.name,mapArgs(tool,{dir:path.dirname(target.absolute),path:path.dirname(target.absolute)}));
  }
  async callPathTool(name,file){
    const tool=this.tools.get(name);return this.mcp.callTool(name,mapArgs(tool,{path:file}));
  }
  async createBinding(item,operationRef){
    const target=this.resolveTarget(item.targetRelativePath),importedContentDigest=await fileHash(target.absolute);
    if(importedContentDigest!==item.sourceDigest)throw new AdapterError("digest_mismatch","Imported bytes differ from approved Representation.");
    if(!this.tools.has("assets-query-asset-info"))throw new AdapterError("capability_mismatch","AssetInfo query is required before Binding.");
    const info=normalizeAssetInfo(await this.callPathTool("assets-query-asset-info",target.absolute));
    const frame=info.subAssets.find(x=>x.type==="cc.SpriteFrame");
    const binding={artifactVersionRef:item.artifactVersionRef,representationRef:item.representationRef,sourceDigest:item.sourceDigest,
      importedContentDigest,engineId:"COCOS",engineVersion:this.engineTarget.engineVersion,projectRef:this.projectRef,
      nativePath:target.absolute,dbUrl:info.url??"db://assets/"+item.targetRelativePath,parentUuid:info.parentUuid,
      importer:info.importer,spriteFrameUuid:frame?.uuid??null,subAssets:info.subAssets,
      metaDigest:await fileHash(target.absolute+".meta"),operationRef,mappingState:"valid",observedAt:new Date().toISOString()};
    this.bindings.set(item.targetRelativePath,binding);return binding;
  }
}
function mapArgs(tool,values){
  const props=tool?.inputSchema?.properties??{},args={};
  const aliases={source:["source","sourcePath","src","file"],target:["target","targetPath","destination","dest"],options:["options","importOptions"],
    path:["path","assetPath","filePath","url","dbUrl"],dir:["dir","directory","path","url"]};
  for(const [semantic,value] of Object.entries(values)){const key=(aliases[semantic]??[semantic]).find(x=>Object.hasOwn(props,x));if(key)args[key]=value;}
  const missing=(tool?.inputSchema?.required??[]).filter(x=>!Object.hasOwn(args,x));
  if(missing.length)throw new AdapterError("tool_schema_unsupported","Cannot map required MCP arguments: "+missing.join(", "));
  return args;
}
export function normalizeAssetInfo(value){
  let root=value;if(typeof root==="string"){try{root=JSON.parse(root);}catch{}}
  if(root?.content?.length===1&&root.content[0].type==="text"){try{root=JSON.parse(root.content[0].text);}catch{}}
  for(const item of Array.isArray(root)?root:[root]){
    if(!item||typeof item!=="object")continue;
    const uuid=item.uuid??item.UUID??item.id;if(!uuid)continue;
    const raw=item.subAssets??item.subassets??[];
    const subAssets=Array.isArray(raw)?raw.map(x=>({uuid:x.uuid??x.UUID??x.id??null,type:x.type??x.assetType??x.className??null,name:x.name??x.displayName??null,url:x.url??null}))
      :Object.entries(raw).map(([name,x])=>({uuid:x?.uuid??x?.UUID??null,type:x?.type??x?.assetType??x?.className??null,name,url:x?.url??null}));
    return {parentUuid:uuid,url:item.url??item.dbUrl??item.path??null,importer:item.importer??item.importerName??null,subAssets};
  }
  throw new AdapterError("asset_info_unrecognized","No recognizable Cocos AssetInfo in MCP result.",value);
}
