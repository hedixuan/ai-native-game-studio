export const PORTS=Object.freeze({
  adapter:{describeCapabilities:"function",preview:"function",apply:"function",reconcile:"function"},
  operationRepository:{findById:"function",findByIdempotency:"function",save:"function"},
  itemRepository:{saveMany:"function"},bindingRepository:{saveMany:"function"},
  unitOfWork:{transaction:"function"},workspaceRevision:{capture:"function"},
  lockManager:{acquire:"function",release:"function"},authorization:{verify:"function"},
  evidence:{append:"function"},outbox:{append:"function"}
});
export function assertPort(name,implementation,contract){
  if(!implementation||typeof implementation!=="object")throw new TypeError("Missing port: "+name);
  for(const [method,expected] of Object.entries(contract))if(typeof implementation[method]!==expected)
    throw new TypeError("Port "+name+" must implement "+method+"()");
}
export function assertPorts(ports){for(const [name,contract] of Object.entries(PORTS))assertPort(name,ports[name],contract);return ports;}
