import {createEngineResourceBinding,createImportOperation,OPERATION_STATUS,summarizeImportItems,transitionImportItem,transitionOperation} from "./domain.mjs";
import {assertPorts} from "./ports.mjs";
const now=()=>new Date().toISOString();
const idempotencyConflict=()=>{const e=new Error("Idempotency key reused with a different request digest.");e.code="idempotency_conflict";return e;};
export class EngineImportDomainService{
 constructor(ports){this.ports=assertPorts(ports);}
 async prepare(command){
  const existing=await this.ports.operationRepository.findByIdempotency(command.idempotencyScope,command.idempotencyKey);
  if(existing){if(existing.idempotency.requestDigest!==command.requestDigest)throw idempotencyConflict();return existing;}
  // All adapter and workspace calls happen before opening the database transaction.
  const capabilities=await this.ports.adapter.describeCapabilities({projectId:command.projectId,engineProfileId:command.engineProfileId});
  const revision=await this.ports.workspaceRevision.capture({projectId:command.projectId,engineProfileId:command.engineProfileId,targets:command.items.map(x=>x.targetAssetDbUrl)});
  const plan=await this.ports.adapter.preview({command,capabilities,workspaceRevision:revision});
  if(!plan?.planHash||!Array.isArray(plan.items)||plan.items.length!==command.items.length)throw new Error("Adapter preview must return a plan hash and one result per requested item.");
  let operation=createImportOperation({...command,planHash:plan.planHash,workspaceSnapshotRef:revision.snapshotRef,adapterPlanRef:plan.planRef??null,adapterWorkspaceSnapshotRef:plan.workspaceSnapshotRef??null,capabilitySnapshotRef:capabilities.snapshotRef??null,adapterId:capabilities.adapterId,adapterVersion:capabilities.adapterVersion,contractVersion:capabilities.contractVersion,createdAt:now(),items:command.items.map((item,i)=>({...item,plannedAction:plan.items[i].action??"import",status:plan.items[i].conflict?"conflict":"planned"}))});
  if(operation.approvalRequired)operation=transitionOperation(operation,OPERATION_STATUS.AWAITING_APPROVAL,{actorRef:command.createdBy,reason:"approval_required"});
  return this.ports.unitOfWork.transaction(async()=>{
   // Recheck inside the transaction to close the race before the unique idempotency constraint is committed.
   const raced=await this.ports.operationRepository.findByIdempotency(command.idempotencyScope,command.idempotencyKey);
   if(raced){if(raced.idempotency.requestDigest!==command.requestDigest)throw idempotencyConflict();return raced;}
   await this.ports.operationRepository.save(operation);await this.ports.itemRepository.saveMany(operation.items);
   await this.ports.outbox.append({id:"evt:"+operation.id+":"+operation.status,type:"engine_import."+operation.status,aggregateId:operation.id,occurredAt:operation.createdAt,payload:{projectId:operation.projectId,artifactVersionId:operation.artifactVersionId,planHash:operation.plan.hash}});
   return operation;
  });
 }
 async apply({operationId,approvalRef=null,actorRef}){
  let operation=await this.ports.operationRepository.findById(operationId);
  if(!operation)throw new Error("EngineImportOperation not found: "+operationId);
  if(![OPERATION_STATUS.PLANNED,OPERATION_STATUS.AWAITING_APPROVAL].includes(operation.status))throw new Error("Operation cannot be applied from status "+operation.status);
  const lock=await this.ports.lockManager.acquire({projectId:operation.projectId,engineProfileId:operation.engineProfileId,targets:operation.items.map(x=>x.targetAssetDbUrl),ownerRef:operation.id});
  let externalCallStarted=false;
  try{
   const current=await this.ports.workspaceRevision.capture({projectId:operation.projectId,engineProfileId:operation.engineProfileId,targets:operation.items.map(x=>x.targetAssetDbUrl)});
   if(current.snapshotRef!==operation.plan.workspaceSnapshotRef){operation=transitionOperation(operation,OPERATION_STATUS.EXPIRED,{actorRef,reason:"workspace_revision_changed"});await this.persistOperation(operation);await this.ports.lockManager.release(lock);return operation;}
   if(operation.approvalRequired){const grant=await this.ports.authorization.verify({approvalRef,actorRef,operationId,projectId:operation.projectId,planHash:operation.plan.hash,action:"import"});if(!grant?.valid){operation=transitionOperation(operation,OPERATION_STATUS.REJECTED,{actorRef,reason:grant?.reason??"approval_invalid"});await this.persistOperation(operation);await this.ports.lockManager.release(lock);return operation;}operation.approvalRef=approvalRef;}
   operation.lockRef=lock.lockRef;operation=transitionOperation(operation,OPERATION_STATUS.APPLYING,{actorRef});operation.items=operation.items.map(item=>item.status==="planned"?transitionImportItem(item,"applying"):item);await this.persistOperation(operation);
   externalCallStarted=true;
   const applied=await this.ports.adapter.apply({operation,adapterPlanRef:operation.plan.adapterPlanRef,planHash:operation.plan.hash,approvalRef,idempotencyKey:operation.idempotency.key});
   operation.adapterOperationRef=applied?.operationRef??null;operation=transitionOperation(operation,OPERATION_STATUS.RECONCILING,{actorRef,data:{adapterOperationRef:operation.adapterOperationRef}});
   await this.persistOperation(operation);return await this.reconcile({operationId,actorRef});
  }catch(error){
   if(!externalCallStarted){await this.ports.lockManager.release(lock);throw error;}
   operation=await this.ports.operationRepository.findById(operationId);
   if(operation&&[OPERATION_STATUS.APPLYING,OPERATION_STATUS.RECONCILING].includes(operation.status)){operation=transitionOperation(operation,OPERATION_STATUS.UNKNOWN,{actorRef,reason:error.code??"external_outcome_unknown",data:{message:error.message}});await this.persistOperation(operation);}
   return operation;
  }
 }
 async reconcile({operationId,actorRef="system"}){
  let operation=await this.ports.operationRepository.findById(operationId);
  if(!operation)throw new Error("EngineImportOperation not found: "+operationId);
  if(![OPERATION_STATUS.RECONCILING,OPERATION_STATUS.UNKNOWN,OPERATION_STATUS.PARTIALLY_SUCCEEDED].includes(operation.status))throw new Error("Operation cannot be reconciled from status "+operation.status);
  if(operation.status!==OPERATION_STATUS.RECONCILING){operation=transitionOperation(operation,OPERATION_STATUS.RECONCILING,{actorRef});await this.persistOperation(operation);}
  let result;
  try{
   result=await this.ports.adapter.reconcile({operation,operationRef:operation.adapterOperationRef,idempotencyKey:operation.idempotency.key});
   if(!result||!Array.isArray(result.items))throw new Error("Adapter reconcile must return item observations.");
   const expected=new Map(operation.items.map(item=>[item.id,item]));
   const seen=new Set();
   for(const observed of result.items){
    if(!expected.has(observed.itemId))throw new Error("Adapter returned an unknown import item: "+observed.itemId);
    if(seen.has(observed.itemId))throw new Error("Adapter returned a duplicate import item: "+observed.itemId);
    seen.add(observed.itemId);
    if(["imported","reused"].includes(observed.status)){
     if(!observed.binding)throw new Error("Successful import item is missing its EngineResourceBinding.");
     if(observed.binding.assetDbUrl!==expected.get(observed.itemId).targetAssetDbUrl)
      throw new Error("Binding AssetDB URL does not match the planned target for item "+observed.itemId);
    }
   }
  }catch(error){
   operation=transitionOperation(operation,OPERATION_STATUS.UNKNOWN,{actorRef,reason:error.code??"reconciliation_unavailable",data:{message:error.message}});
   await this.persistOperation(operation);return operation;
  }
  const byId=new Map(result.items.map(x=>[x.itemId,x]));
  const updatedItems=operation.items.map(item=>{
   const observed=byId.get(item.id);
   if(!observed){if(["applying","unknown"].includes(item.status))return transitionImportItem(item,"unknown");return item;}
   if(item.status===observed.status)return{...item,error:observed.error??null};
   return transitionImportItem(item,observed.status,{error:observed.error??null,bindingId:observed.binding?.id??null,observedAssetInfoDigest:observed.assetInfoDigest??null});
  });
  const sourceItems=new Map(operation.items.map(item=>[item.id,item]));
  const bindings=result.items.filter(x=>x.binding).map(x=>createEngineResourceBinding({...x.binding,
   createdByOperationId:operation.id,projectId:operation.projectId,engineProfileId:operation.engineProfileId,
   artifactVersionId:operation.artifactVersionId,representationId:operation.representationId,
   sourceContentDigest:sourceItems.get(x.itemId).sourceDigest,importProfileRef:operation.importProfileRef}));
  const summary=result.unknown===true?OPERATION_STATUS.UNKNOWN:summarizeImportItems(updatedItems);operation.items=updatedItems;operation=transitionOperation(operation,summary,{actorRef,reason:result.reason??null,data:{observedItemCount:result.items.length}});
  await this.ports.unitOfWork.transaction(async()=>{await this.ports.operationRepository.save(operation);await this.ports.itemRepository.saveMany(updatedItems);if(bindings.length)await this.ports.bindingRepository.saveMany(bindings);await this.ports.evidence.append({type:"engine_import.reconciliation",operationId,capturedAt:now(),payload:result.evidence??{itemCount:result.items.length}});await this.ports.outbox.append({id:"evt:"+operation.id+":reconciled:"+operation.rowVersion,type:"engine_import."+operation.status,aggregateId:operation.id,occurredAt:now(),payload:{itemStatuses:updatedItems.map(x=>({id:x.id,status:x.status}))}});});
  if(operation.status!==OPERATION_STATUS.UNKNOWN)await this.ports.lockManager.release({lockRef:operation.lockRef,ownerRef:operation.id});
  return operation;
 }
 async persistOperation(operation){await this.ports.unitOfWork.transaction(async()=>{await this.ports.operationRepository.save(operation);await this.ports.itemRepository.saveMany(operation.items);await this.ports.outbox.append({id:"evt:"+operation.id+":"+operation.rowVersion,type:"engine_import."+operation.status,aggregateId:operation.id,occurredAt:now(),payload:{statusReason:operation.statusReason}});});}
}
