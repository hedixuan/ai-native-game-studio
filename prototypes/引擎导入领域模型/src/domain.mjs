export const OPERATION_STATUS = Object.freeze({
  PLANNED:"planned", AWAITING_APPROVAL:"awaiting_approval", APPLYING:"applying",
  CANCEL_REQUESTED:"cancel_requested", RECONCILING:"reconciling", UNKNOWN:"unknown",
  PARTIALLY_SUCCEEDED:"partially_succeeded", SUCCEEDED:"succeeded", FAILED:"failed",
  REJECTED:"rejected", EXPIRED:"expired", CANCELLED:"cancelled", CLOSED_WITH_EXCEPTIONS:"closed_with_exceptions"
});
export const ITEM_STATUS = Object.freeze({
  PLANNED:"planned", CONFLICT:"conflict", APPLYING:"applying", UNKNOWN:"unknown",
  IMPORTED:"imported", REUSED:"reused", FAILED:"failed", SKIPPED:"skipped", CANCELLED:"cancelled"
});
export const BINDING_LIFECYCLE = Object.freeze({ACTIVE:"active",SUPERSEDED:"superseded",RETIRED:"retired"});
export const BINDING_INTEGRITY = Object.freeze({UNVERIFIED:"unverified",VALID:"valid",STALE:"stale",MISSING:"missing",CONFLICT:"conflict",INVALID:"invalid"});

const operationTransitions = {
  planned:["awaiting_approval","applying","cancelled","expired","rejected"],
  awaiting_approval:["applying","cancelled","expired","rejected"],
  applying:["reconciling","unknown","failed","cancel_requested","partially_succeeded","succeeded"],
  cancel_requested:["reconciling","unknown","cancelled","succeeded","partially_succeeded"],
  reconciling:["unknown","succeeded","partially_succeeded","failed","cancelled","closed_with_exceptions"],
  unknown:["reconciling","succeeded","partially_succeeded","failed","cancelled"],
  partially_succeeded:["reconciling","succeeded","closed_with_exceptions"],
  succeeded:[],failed:[],rejected:[],expired:[],cancelled:[],closed_with_exceptions:[]
};
const itemTransitions = {
  planned:["conflict","applying","skipped","cancelled"], conflict:["planned","skipped"],
  applying:["unknown","imported","reused","failed","cancelled"],
  unknown:["imported","reused","failed","conflict","unknown"],
  imported:[],reused:[],failed:[],skipped:[],cancelled:[]
};
const required=(v,n)=>{if(typeof v!=="string"||!v.trim())throw new TypeError(n+" must be a non-empty string");return v;};
const clone=v=>structuredClone(v);
const timestamp=v=>v??new Date().toISOString();

export function createImportItem(input){
  for(const k of ["id","targetAssetDbUrl","sourceContentRef","sourceDigest","expectedAssetType"])required(input[k],k);
  return {id:input.id,targetAssetDbUrl:input.targetAssetDbUrl,targetNativePath:input.targetNativePath??null,
    sourceContentRef:input.sourceContentRef,sourceDigest:input.sourceDigest,expectedAssetType:input.expectedAssetType,
    plannedAction:input.plannedAction??"import",status:input.status??ITEM_STATUS.PLANNED,
    adapterOperationRef:null,bindingId:null,observedAssetInfoDigest:null,error:null,rowVersion:1};
}
export function createImportOperation(input){
  for(const k of ["id","projectId","engineProfileId","artifactVersionId","representationId","sourceDigest","importProfileRef",
    "idempotencyScope","idempotencyKey","requestDigest","createdBy","adapterId","adapterVersion","contractVersion","planHash","workspaceSnapshotRef"])required(input[k],k);
  if(!Array.isArray(input.items)||!input.items.length)throw new TypeError("items must be a non-empty array");
  if(new Set(input.items.map(x=>x.id)).size!==input.items.length)throw new TypeError("item ids must be unique");
  const createdAt=timestamp(input.createdAt);
  return {id:input.id,projectId:input.projectId,engineProfileId:input.engineProfileId,
    artifactVersionId:input.artifactVersionId,representationId:input.representationId,sourceDigest:input.sourceDigest,
    importProfileRef:input.importProfileRef,idempotency:{scope:input.idempotencyScope,key:input.idempotencyKey,requestDigest:input.requestDigest},
    adapter:{id:input.adapterId,version:input.adapterVersion,contractVersion:input.contractVersion},
    plan:{hash:input.planHash,workspaceSnapshotRef:input.workspaceSnapshotRef,capabilitySnapshotRef:input.capabilitySnapshotRef??null},
    approvalRequired:input.approvalRequired===true,approvalRef:null,adapterOperationRef:null,
    sourceTaskRunId:input.sourceTaskRunId??null,createdBy:input.createdBy,createdAt,startedAt:null,completedAt:null,
    status:OPERATION_STATUS.PLANNED,statusReason:null,lockRef:null,retryOfOperationId:input.retryOfOperationId??null,
    supersedesOperationId:input.supersedesOperationId??null,rowVersion:1,
    items:input.items.map(createImportItem),
    events:[{type:"engine_import.planned",at:createdAt,actorRef:input.createdBy}]};
}
export function transitionOperation(operation,nextStatus,{at,actorRef="system",reason=null,data=null}={}){
  if(!(operationTransitions[operation.status]??[]).includes(nextStatus))
    throw new Error("Illegal EngineImportOperation transition: "+operation.status+" -> "+nextStatus);
  const next=clone(operation);next.status=nextStatus;next.statusReason=reason;next.rowVersion++;
  if(nextStatus===OPERATION_STATUS.APPLYING&&!next.startedAt)next.startedAt=timestamp(at);
  if([OPERATION_STATUS.SUCCEEDED,OPERATION_STATUS.FAILED,OPERATION_STATUS.REJECTED,OPERATION_STATUS.EXPIRED,
    OPERATION_STATUS.CANCELLED,OPERATION_STATUS.CLOSED_WITH_EXCEPTIONS].includes(nextStatus))next.completedAt=timestamp(at);
  next.events.push({type:"engine_import."+nextStatus,at:timestamp(at),actorRef,reason,data});return next;
}
export function transitionImportItem(item,nextStatus,{error=null,bindingId=null,observedAssetInfoDigest=null}={}){
  if(!(itemTransitions[item.status]??[]).includes(nextStatus))
    throw new Error("Illegal EngineImportItem transition: "+item.status+" -> "+nextStatus);
  const next=clone(item);next.status=nextStatus;next.error=error;next.bindingId=bindingId??next.bindingId;
  next.observedAssetInfoDigest=observedAssetInfoDigest??next.observedAssetInfoDigest;next.rowVersion++;return next;
}
export function summarizeImportItems(items){
  if(!Array.isArray(items)||!items.length)throw new TypeError("items must be non-empty");
  const success=items.filter(x=>[ITEM_STATUS.IMPORTED,ITEM_STATUS.REUSED].includes(x.status)).length;
  if(items.some(x=>[ITEM_STATUS.UNKNOWN,ITEM_STATUS.APPLYING].includes(x.status)))return OPERATION_STATUS.UNKNOWN;
  if(items.some(x=>x.status===ITEM_STATUS.PLANNED))return OPERATION_STATUS.RECONCILING;
  if(success===items.length)return OPERATION_STATUS.SUCCEEDED;
  if(success>0)return OPERATION_STATUS.PARTIALLY_SUCCEEDED;
  if(items.every(x=>[ITEM_STATUS.FAILED,ITEM_STATUS.CONFLICT,ITEM_STATUS.SKIPPED,ITEM_STATUS.CANCELLED].includes(x.status)))return OPERATION_STATUS.FAILED;
  return OPERATION_STATUS.RECONCILING;
}
export function createEngineResourceBinding(input){
  for(const k of ["id","projectId","engineProfileId","artifactVersionId","representationId","assetDbUrl","createdByOperationId"])required(input[k],k);
  if(!input.nativeResource||typeof input.nativeResource!=="object")throw new TypeError("nativeResource is required");
  return {id:input.id,projectId:input.projectId,engineProfileId:input.engineProfileId,
    artifactVersionId:input.artifactVersionId,representationId:input.representationId,assetDbUrl:input.assetDbUrl,
    nativePath:input.nativePath??null,nativeResource:clone(input.nativeResource),
    sourceContentDigest:required(input.sourceContentDigest,"sourceContentDigest"),
    importedContentDigest:input.importedContentDigest??null,metaDigest:input.metaDigest??null,
    importProfileRef:required(input.importProfileRef,"importProfileRef"),
    lifecycleState:input.lifecycleState??BINDING_LIFECYCLE.ACTIVE,
    integrityState:input.integrityState??BINDING_INTEGRITY.UNVERIFIED,
    createdByOperationId:input.createdByOperationId,lastSuccessfulOperationId:input.lastSuccessfulOperationId??input.createdByOperationId,
    createdAt:timestamp(input.createdAt),lastObservedAt:input.lastObservedAt??null,rowVersion:1};
}
export function engineResourceIdentityKey({projectId,engineProfileId,assetDbUrl,nativeSubAssetKey="$root"}){
  return [projectId,engineProfileId,assetDbUrl,nativeSubAssetKey].map(v=>encodeURIComponent(required(v,"identity component"))).join("|");
}
