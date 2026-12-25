export class McpError extends Error {
  constructor(code, message, details) { super(message); this.name="McpError"; this.code=code; this.details=details; }
}
export class StreamableMcpClient {
  constructor({endpoint,fetchImpl=fetch,timeoutMs=30000,protocolVersion="2025-03-26"}) {
    this.endpoint=endpoint; this.fetchImpl=fetchImpl; this.timeoutMs=timeoutMs;
    this.protocolVersion=protocolVersion; this.sessionId=null; this.nextId=1; this.initialized=false;
  }
  async initialize() {
    const result=await this.request("initialize",{protocolVersion:this.protocolVersion,capabilities:{},clientInfo:{name:"ai-native-game-studio-cocos-adapter",version:"0.1.0"}});
    if(result?.protocolVersion!==this.protocolVersion) throw new McpError("protocol_mismatch","Unsupported MCP protocol version.");
    await this.notify("notifications/initialized",{});
    this.initialized=true; return result;
  }
  async listTools() {
    this.ready(); const tools=[]; let cursor;
    do { const page=await this.request("tools/list",cursor?{cursor}:{}); tools.push(...(page?.tools??[])); cursor=page?.nextCursor; } while(cursor);
    return tools;
  }
  async callTool(name,args={}) {
    this.ready(); const result=await this.request("tools/call",{name,arguments:args});
    if(result?.isError) throw new McpError("tool_error",(result.content??[]).map(x=>x.text??"").join("\n"),result);
    return unwrap(result);
  }
  ready(){if(!this.initialized)throw new McpError("not_initialized","MCP session is not initialized.");}
  async notify(method,params){await this.send({jsonrpc:"2.0",method,params});}
  async request(method,params){
    const id=this.nextId++, messages=await this.send({jsonrpc:"2.0",id,method,params});
    const response=messages.find(x=>x?.id===id);
    if(!response)throw new McpError("missing_response","No JSON-RPC response for "+method,messages);
    if(response.error)throw new McpError(response.error.code??"rpc_error",response.error.message??"MCP error",response.error.data);
    return response.result;
  }
  async send(payload){
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),this.timeoutMs);
    try{
      const headers={"content-type":"application/json",accept:"application/json, text/event-stream"};
      if(this.sessionId){headers["mcp-session-id"]=this.sessionId;headers["MCP-Protocol-Version"]=this.protocolVersion;}
      const response=await this.fetchImpl(this.endpoint,{method:"POST",headers,body:JSON.stringify(payload),signal:controller.signal});
      const session=response.headers.get("mcp-session-id"); if(session)this.sessionId=session;
      if(response.status===202||response.status===204)return [];
      if(!response.ok)throw new McpError("http_error","MCP HTTP "+response.status+": "+(await response.text()).slice(0,500));
      const body=await response.text();
      if((response.headers.get("content-type")??"").includes("text/event-stream"))return parseSse(body);
      if(!body)return [];
      const value=JSON.parse(body); return Array.isArray(value)?value:[value];
    }catch(error){
      if(error instanceof McpError)throw error;
      throw new McpError(controller.signal.aborted?"transport_timeout":"transport_error",
        controller.signal.aborted?"MCP timeout; external state may be unknown.":error.message,{cause:String(error)});
    }finally{clearTimeout(timer);}
  }
}
function parseSse(body){
  return body.split(/\r?\n\r?\n/).flatMap(event=>{
    const data=event.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trim()).join("\n");
    if(!data||data==="[DONE]")return [];
    try{return [JSON.parse(data)];}catch{return [];}
  });
}
function unwrap(result){
  if(!Array.isArray(result?.content))return result;
  const texts=result.content.filter(x=>x.type==="text").map(x=>x.text??"");
  if(texts.length===1){try{return JSON.parse(texts[0]);}catch{return texts[0];}}
  return texts.map(x=>{try{return JSON.parse(x);}catch{return x;}});
}
