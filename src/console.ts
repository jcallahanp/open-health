// Web MCP console at /console (port of health-mcp's console; same owner session as the dashboard).
// GET /console: the page. It lists the server's tools live (tools/list), builds a form from each tool's JSON input
// schema and runs it (tools/call), showing the exact JSON-RPC request and response, HTTP status and time.
// POST /console/rpc: one JSON-RPC message (initialize, notifications/initialized, tools/list or tools/call only).
// It needs the owner (session, demo mode or the local no-auth bypass) AND a same-origin request, and runs the message
// in-process through the SAME MCP handler Claude uses at /mcp. Nothing goes over the network to /mcp.
import { esc, isOwner, noStore, toSignin } from "./auth";
import { FAVICON_LINK, TOKENS_CSS, TOPBAR_CSS, errorPage, topbar } from "./layout";

export type Handler = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const MAX_BODY = 64 * 1024;
const ALLOWED = new Set(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
const PRIVATE = { ...noStore, "referrer-policy": "same-origin" };
export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const json = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...PRIVATE } });
const rpcError = (id: unknown, code: number, message: string, status: number) =>
	json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);

// GET /console: signed out -> /signin (which returns here); no data in the page itself.
export async function consolePage(request: Request, env: Env, o: { demo: boolean; signOut: boolean }) {
	const url = new URL(request.url);
	if (request.method !== "GET" && request.method !== "HEAD") {
		return errorPage(405, undefined, { allow: "GET", ...PRIVATE });
	}
	if (!(await isOwner(env, request))) return toSignin(url, "console");
	const auth = o.demo ? "none (demo mode)" : o.signOut ? "owner session (console) · OAuth (AI apps)" : "local no-auth (localhost)";
	const page = PAGE.replace("{{TOPBAR}}", () => topbar("console", o)).replace("{{ENDPOINT}}", () => esc(`${url.origin}/mcp`)).replace("{{AUTH}}", () => auth).replace("{{DEMO}}", () => String(o.demo));
	return new Response(page, {
		headers: { "content-type": "text/html; charset=utf-8", ...PRIVATE, "content-security-policy": PAGE_CSP, "x-frame-options": "DENY" },
	});
}

// POST /console/rpc: same-origin + owner, then the message goes to the MCP handler in-process.
export async function consoleRpc(request: Request, env: Env, ctx: ExecutionContext, mcp: Handler) {
	const url = new URL(request.url);
	if (request.method !== "POST") return rpcError(null, -32600, "POST only", 405);
	// Same origin only: a browser sends Origin on every POST; without it, Sec-Fetch-Site must say same-origin.
	const origin = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	if (origin ? origin !== url.origin : site !== "same-origin") return rpcError(null, -32600, "Forbidden: cross-site request", 403);
	if (!(await isOwner(env, request))) return rpcError(null, -32600, "Not signed in", 401);
	if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
		return rpcError(null, -32700, "Content-Type must be application/json", 415);
	}
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return rpcError(null, -32600, "Request too large", 413);
	const text = await request.text();
	if (new TextEncoder().encode(text).length > MAX_BODY) return rpcError(null, -32600, "Request too large", 413);

	let msg: any;
	try {
		msg = JSON.parse(text);
	} catch {
		return rpcError(null, -32700, "Parse error", 400);
	}
	if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
		return rpcError(msg?.id, -32600, "Invalid request: one JSON-RPC 2.0 message", 400);
	}
	if (!ALLOWED.has(msg.method)) return rpcError(msg.id, -32601, "Method not allowed in the console", 400);
	if ((msg.id === undefined) !== msg.method.startsWith("notifications/")) return rpcError(msg.id, -32600, "Invalid request: id", 400);

	// In-process call of the MCP handler (never over the network).
	const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream", host: url.host });
	const pv = request.headers.get("mcp-protocol-version");
	if (pv && /^[\w.-]{1,32}$/.test(pv)) headers.set("mcp-protocol-version", pv);
	const res = await mcp(new Request(new URL("/mcp", url.origin), { method: "POST", headers, body: text }), env, ctx);
	const body = await res.text();
	if (!body.trim()) return new Response(null, { status: res.status, headers: PRIVATE });

	// The handler may answer as JSON or as a short event stream; return the JSON-RPC message itself.
	let out: any = null;
	if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
		for (const line of body.split(/\r?\n/)) {
			if (!line.startsWith("data:")) continue;
			try {
				const m = JSON.parse(line.slice(5));
				if (out === null || m?.id === msg.id) out = m;
			} catch {}
		}
	} else {
		try {
			out = JSON.parse(body);
		} catch {}
	}
	if (out === null) return rpcError(msg.id, -32603, "Unreadable response from the MCP handler", 502);
	return json(out, res.status);
}

const CSS = `${TOKENS_CSS}
body{line-height:1.35}
${TOPBAR_CSS}
.wrap{max-width:1440px;margin:0 auto;padding:16px 16px 48px;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em}
h2{margin:0;font-size:20px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.sub{font-size:13px;color:#9aa1ab;margin-top:4px}
.strip{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:12px;color:#9aa1ab;background:#1a1d22;border-radius:16px;padding:12px 16px}
.strip b{color:#f1f2f4;font-weight:600}.strip code{color:#f1f2f4;overflow-wrap:anywhere}
.ex{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.ex .k{margin-right:4px}
.exb{border:0;border-radius:12px;min-height:var(--tap);padding:0 14px;background:#23272e;color:#f1f2f4;font:inherit;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:8px}
.exb:hover{background:#2c3038}.exb:disabled{opacity:.5;cursor:default}
.cols{display:grid;grid-template-columns:330px minmax(0,1fr);gap:16px;align-items:start}
.card{background:#23272e;border-radius:22px;padding:18px 20px;display:flex;flex-direction:column;gap:12px;min-width:0}
.hd{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.k{font-size:12px;color:#9aa1ab}
input,select,textarea{background:#1d2026;color:#f1f2f4;border:1px solid #2c3038;border-radius:10px;font:inherit;padding:8px 10px;width:100%}
textarea{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;min-height:96px;resize:vertical}
input:focus,select:focus,textarea:focus{outline:2px solid var(--focus);outline-offset:1px}
input[aria-invalid=true],select[aria-invalid=true],textarea[aria-invalid=true]{border-color:var(--err)}
.fe{color:var(--err);font-size:13px;font-weight:600}
.note-w{background:rgba(242,184,75,.10);border:1px solid rgba(242,184,75,.4);color:#f8dca6;border-radius:12px;padding:10px 12px;font-size:13px}
.tl{display:flex;flex-direction:column;gap:2px;max-height:68vh;overflow:auto;margin:0 -8px;padding:0 8px}
.ti{border:0;background:transparent;color:#f1f2f4;text-align:left;font:inherit;padding:8px 10px;border-radius:10px;cursor:pointer;display:flex;flex-direction:column;gap:2px;min-width:0}
.ti:hover{background:#1d2026}.ti[aria-pressed=true]{background:#1d2026;box-shadow:inset 3px 0 0 #ff5c70}
.ti b{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;font-weight:600;display:flex;gap:6px;align-items:center}
.ti span{color:#8f96a0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dot{width:7px;height:7px;border-radius:50%;flex:none;display:inline-block}
.desc{white-space:pre-wrap;color:#c9ced6;font-size:13px;line-height:1.45;margin:0}
.fs{display:flex;flex-direction:column;gap:12px}
.f{display:flex;flex-direction:column;gap:4px}.f label{font-size:13px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.f .k{font-family:Inter,system-ui,sans-serif;font-weight:400}
.req{color:#ff5c70}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.sm{border:0;background:#1d2026;color:#c9ced6;border-radius:8px;min-height:36px;padding:0 12px;font:inherit;font-size:12px;cursor:pointer;align-self:flex-start}
.chk{display:inline-flex;gap:8px;align-items:center;font-size:13px;color:#c9ced6;cursor:pointer}.chk input{width:auto}
.pill{font-size:12px;font-weight:600;border-radius:999px;padding:3px 9px;white-space:nowrap}
pre{margin:0;background:#1d2026;border-radius:12px;padding:12px 14px;overflow:auto;font-size:12px;line-height:1.45;max-height:460px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
details>pre{margin-top:6px}
summary{cursor:pointer;font-size:13px;font-weight:600;color:#c9ced6;min-height:var(--tap);display:flex;align-items:center}
.empty{color:#9aa1ab;font-size:13px;padding:22px 0;text-align:center}
.err{color:#f2b84b;font-size:13px;white-space:pre-wrap}.err:empty{display:none}
.hist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.hist button{width:100%;border:0;background:transparent;color:#f1f2f4;font:inherit;font-size:13px;text-align:left;cursor:pointer;padding:7px 8px;border-radius:8px;display:grid;grid-template-columns:72px minmax(0,1fr) 56px 70px;gap:8px;align-items:center}
.hist button:hover{background:#1d2026}.hist .m{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.num{font-variant-numeric:tabular-nums}.r{text-align:right}
@media (max-width:900px){.cols{grid-template-columns:minmax(0,1fr)}.tl{max-height:300px}}
@media (max-width:640px){h1{font-size:24px}.card{padding:16px 14px;border-radius:18px}.hist button{grid-template-columns:78px minmax(0,1fr) 36px 52px;font-size:12px}.exb{flex:1 1 auto}}`;

// A few one-click calls for first-time visitors: [button label, tool, arguments].
const EXAMPLES: [string, string, Record<string, unknown>][] = [
	["Log a meal", "log_meal", { description: "Chicken burrito bowl, extra chicken", meal_type: "lunch", kcal: 720, protein_g: 52, carbs_g: 78, fat_g: 20, fiber_g: 12 }],
	["This week's nutrition", "get_nutrition_summary", {}],
	["Exercise history: Squat", "get_exercise_history", { exercise: "Squat" }],
	["Today's meds", "get_med_log", {}],
];

// Browser code: builds every node with textContent (tool output is never parsed as HTML).
const JS = `(function(){
var RPC="/console/rpc",DEMO={{DEMO}},EX=${JSON.stringify(EXAMPLES)},pv=null,nid=1,tools=[],cur=null,hist=[],raw=false;
var WRITE=/^(log_|set_|update_|delete_|create_|edit_)/;
function $(id){return document.getElementById(id);}
function el(t,a,c){var e=document.createElement(t);if(a)for(var k in a){var v=a[k];if(v==null||v===false)continue;if(k==="text")e.textContent=v;else if(k.slice(0,2)==="on")e.addEventListener(k.slice(2),v);else e.setAttribute(k,v===true?"":v);}
(c||[]).forEach(function(x){if(x!=null&&x!==false)e.appendChild(typeof x==="string"?document.createTextNode(x):x);});return e;}
function clear(n){while(n.firstChild)n.removeChild(n.firstChild);return n;}
function pretty(v){return typeof v==="string"?v:JSON.stringify(v,null,2);}
function rpc(method,params,notify){
  var msg={jsonrpc:"2.0"};if(!notify)msg.id=nid++;msg.method=method;if(params!==undefined)msg.params=params;
  var h={"content-type":"application/json"};if(pv)h["mcp-protocol-version"]=pv;
  var t0=performance.now();
  return fetch(RPC,{method:"POST",headers:h,body:JSON.stringify(msg),credentials:"same-origin",cache:"no-store"}).then(function(r){
    return r.text().then(function(t){var b=null;if(t){try{b=JSON.parse(t);}catch(e){b=t;}}return{req:msg,status:r.status,ms:Math.round(performance.now()-t0),body:b,at:new Date()};});
  },function(e){return{req:msg,status:0,ms:Math.round(performance.now()-t0),body:"Network error: "+e,at:new Date()};});
}
function label(r){return r.req.method+(r.req.method==="tools/call"&&r.req.params?" "+r.req.params.name:"");}
function bad(r){return r.status<200||r.status>=300||(r.body&&typeof r.body==="object"&&(r.body.error||(r.body.result&&r.body.result.isError)));}
function record(r){hist.unshift(r);if(hist.length>50)hist.pop();drawHist();if(r.status===401)status("Session expired. Sign in again.",true);return r;}
function status(t,err){var s=$("st");s.textContent=t;s.style.color=err?"#f2b84b":"#3ecf8e";}
function pill(t,c){return el("span",{class:"pill",style:"color:"+c+";background:"+c+"22",text:t});}
function show(r,into){
  var box=clear(into||$("result"));
  var ok=!bad(r),c=ok?"#3ecf8e":"#f2b84b";
  box.appendChild(el("div",{class:"row"},[pill(r.status?"HTTP "+r.status:"No response",c),el("span",{class:"k num",text:r.ms+" ms"}),el("span",{class:"k",text:label(r)+" · "+r.at.toLocaleTimeString()}),
    r.body&&r.body.error?pill("JSON-RPC error "+r.body.error.code,"#f2b84b"):null,r.body&&r.body.result&&r.body.result.isError?pill("tool error","#f2b84b"):null]));
  box.appendChild(el("details",{open:true},[el("summary",{text:"JSON-RPC request (POST "+RPC+")"}),el("pre",{text:pretty(r.req)})]));
  box.appendChild(el("details",{open:true},[el("summary",{text:"JSON-RPC response"}),el("pre",{text:r.body==null?"(no body: notification accepted)":pretty(r.body)})]));
  var cs=r.body&&r.body.result&&r.body.result.content;
  if(Array.isArray(cs))cs.forEach(function(c,i){if(c.type!=="text")return;var t=c.text,p=null;try{p=JSON.parse(t);}catch(e){}
    box.appendChild(el("details",{open:true},[el("summary",{text:"Tool result"+(cs.length>1?" "+(i+1):"")+(p!==null?" (text content, parsed JSON)":" (text content)")}),el("pre",{text:p!==null?pretty(p):t})]));});
}
function drawHist(){var ol=clear($("hist"));$("hn").textContent=hist.length?hist.length+(hist.length===1?" call":" calls")+" this page session (memory only)":"";
  if(!hist.length){ol.appendChild(el("li",{class:"empty",text:"No calls yet"}));return;}
  hist.forEach(function(r){ol.appendChild(el("li",null,[el("button",{type:"button",onclick:function(){show(r);$("result").scrollIntoView({block:"nearest"});}},[
    el("span",{class:"k num",text:r.at.toLocaleTimeString()}),el("span",{class:"m",text:label(r)}),el("span",{class:"num r",style:"color:"+(bad(r)?"#f2b84b":"#3ecf8e"),text:String(r.status||"–")}),el("span",{class:"k num r",text:r.ms+" ms"})])]));});}
// --- JSON schema -> form ---
function unwrap(s){if(!s)return{};if(s.anyOf||s.oneOf){var a=(s.anyOf||s.oneOf).filter(function(x){return x.type!=="null";});if(a.length===1)return Object.assign({},a[0],{description:s.description||a[0].description,default:s.default!==undefined?s.default:a[0].default});}return s;}
function enums(s){if(s.enum)return s.enum;var a=s.anyOf||s.oneOf;if(a&&a.length&&a.every(function(x){return x.const!==undefined;}))return a.map(function(x){return x.const;});return null;}
function kind(s){s=unwrap(s);if(enums(s))return"enum";var t=s.type;if(Array.isArray(t)){t=t.filter(function(x){return x!=="null";});t=t.length===1?t[0]:null;}
  return t==="string"||t==="number"||t==="integer"||t==="boolean"?t:"json";}
function skel(s,d){s=unwrap(s);if((d||0)>6)return null;if(s.default!==undefined)return s.default;var e=enums(s);if(e)return e[0];var t=Array.isArray(s.type)?s.type.filter(function(x){return x!=="null";})[0]:s.type;
  if(t==="object"||s.properties){var o={},p=s.properties||{};Object.keys(p).forEach(function(k){o[k]=skel(p[k],(d||0)+1);});return o;}
  if(t==="array")return s.items?[skel(s.items,(d||0)+1)]:[];if(t==="string")return"";if(t==="number"||t==="integer")return 0;if(t==="boolean")return false;return null;}
function typeLabel(s){s=unwrap(s);var e=enums(s);if(e)return"one of "+e.join(", ");var t=s.type;if(Array.isArray(t))t=t.join(" | ");if(t==="array"&&s.items){var it=unwrap(s.items);return"array of "+(it.type||"values");}return t||"JSON";}
function fields(){var sc=cur.inputSchema||{},p=sc.properties||{},req=sc.required||[];return Object.keys(p).map(function(k){return{k:k,s:p[k],req:req.indexOf(k)>=0,kind:kind(p[k])};});}
function input(f){var s=unwrap(f.s),id="f_"+f.k,e;
  if(f.kind==="enum"){var vals=enums(s);e=el("select",{id:id},[el("option",{value:"",text:f.req?"Choose…":"(not set)"})].concat(vals.map(function(v,i){return el("option",{value:String(i),text:String(v)});})));}
  else if(f.kind==="boolean")e=el("select",{id:id},[el("option",{value:"",text:"(not set)"}),el("option",{value:"true",text:"true"}),el("option",{value:"false",text:"false"})]);
  else if(f.kind==="number"||f.kind==="integer")e=el("input",{id:id,type:"number",step:f.kind==="integer"?"1":"any",inputmode:"decimal",min:s.minimum,max:s.maximum});
  else if(f.kind==="string")e=el("input",{id:id,type:"text",placeholder:/YYYY-MM-DD/.test(s.description||"")?"YYYY-MM-DD":null,autocomplete:"off"});
  else{var sk=JSON.stringify(skel(s),null,2);e=el("textarea",{id:id,placeholder:sk,spellcheck:"false"});if(f.req)e.value=sk;}
  return e;}
function collect(){var a={},errs=[];fields().forEach(function(f){var e=$("f_"+f.k),v=e.value;if(v==="")return;var s=unwrap(f.s);
  if(f.kind==="enum")a[f.k]=enums(s)[Number(v)];else if(f.kind==="boolean")a[f.k]=v==="true";
  else if(f.kind==="number"||f.kind==="integer"){var n=Number(v);if(!isFinite(n))errs.push(f.k+": not a number");else a[f.k]=n;}
  else if(f.kind==="string")a[f.k]=v;else{try{a[f.k]=JSON.parse(v);}catch(x){errs.push(f.k+": invalid JSON ("+x.message+")");}}});
  return{args:a,errs:errs};}
function isWrite(t){return t.annotations&&t.annotations.readOnlyHint!=null?!t.annotations.readOnlyHint:WRITE.test(t.name);}
function select(t){cur=t;raw=false;drawList();var d=clear($("detail"));
  d.appendChild(el("div",{class:"row"},[el("h2",{text:t.name}),isWrite(t)?pill("writes to your database","#f2b84b"):pill("read only","#3ecf8e")]));
  if(t.description)d.appendChild(el("p",{class:"desc",text:t.description}));
  var fs=fields(),form=el("div",{class:"fs",id:"form"});
  if(!fs.length)form.appendChild(el("div",{class:"k",text:"This tool takes no arguments."}));
  fs.forEach(function(f){var s=unwrap(f.s),inp=input(f);if(f.req)inp.setAttribute("aria-required","true");
    var kids=[el("label",{for:"f_"+f.k},[f.k,f.req?el("span",{class:"req",text:" *"}):null," ",el("span",{class:"k",text:typeLabel(f.s)})]),inp,el("div",{class:"fe",id:"e_"+f.k,hidden:true})];
    if(f.kind==="json")kids.push(el("button",{type:"button",class:"sm",onclick:function(){inp.value=JSON.stringify(skel(s),null,2);inp.focus();}},["Insert skeleton"]));
    if(s.description)kids.push(el("div",{class:"k",text:s.description}));
    form.appendChild(el("div",{class:"f"},kids));});
  var rawBox=el("textarea",{id:"raw",spellcheck:"false",style:"display:none;min-height:180px","aria-label":"Raw JSON arguments"});
  var cb=el("input",{type:"checkbox",id:"rawcb",onchange:function(){setRaw(cb.checked);}});
  var run=el("button",{type:"button",class:"btn",id:"run",onclick:go},["Run"]);
  if(fs.some(function(f){return f.req;}))form.insertBefore(el("div",{class:"k",text:"* required"}),form.firstChild);
  d.appendChild(el("div",{class:"note-w",id:"wnote",hidden:true}));
  d.appendChild(form);d.appendChild(rawBox);
  d.appendChild(el("div",{class:"row",style:"justify-content:space-between"},[el("label",{class:"chk",for:"rawcb"},[cb,"Raw JSON arguments"]),run]));
  d.appendChild(el("div",{class:"err",id:"ferr"}));
  clear($("result")).appendChild(el("div",{class:"empty",text:"Run the tool to see the JSON-RPC request and response."}));}
function setRaw(on,value){raw=on;$("rawcb").checked=on;if(on)$("raw").value=value!==undefined?value:JSON.stringify(collect().args,null,2);$("form").style.display=on?"none":"";$("raw").style.display=on?"":"none";}
// Required fields are checked before sending: a message beside each empty one, focus on the first.
function missing(){var first=null;fields().forEach(function(f){var inp=$("f_"+f.k),m=$("e_"+f.k);if(!inp||!m)return;var empty=f.req&&inp.value.trim()==="";
  m.hidden=!empty;m.textContent=empty?"Enter "+f.k+": it is required.":"";
  if(empty){inp.setAttribute("aria-invalid","true");inp.setAttribute("aria-describedby","e_"+f.k);if(!first)first=inp;}else{inp.removeAttribute("aria-invalid");inp.removeAttribute("aria-describedby");}});
  return first;}
function go(){var args,e=$("ferr");e.textContent="";
  if(raw){try{args=JSON.parse($("raw").value||"{}");}catch(x){e.textContent="Raw JSON: "+x.message;return;}if(!args||typeof args!=="object"||Array.isArray(args)){e.textContent="Raw JSON must be an object";return;}
    var need=((cur.inputSchema||{}).required||[]).filter(function(k){return args[k]===undefined||args[k]==="";});
    if(need.length){e.textContent="Required: "+need.join(", ")+". Add "+(need.length>1?"them":"it")+" to the raw JSON.";$("raw").focus();return;}}
  else{var first=missing();if(first){e.textContent="Fill in the required fields marked above.";first.focus();return;}var c=collect();if(c.errs.length){e.textContent=c.errs.join("\\n");return;}args=c.args;}
  var b=$("run");b.disabled=true;b.textContent="Running…";
  return rpc("tools/call",{name:cur.name,arguments:args}).then(function(r){record(r);show(r);b.disabled=false;b.textContent="Run";return r;});}
function example(x){var t=tools.filter(function(t){return t.name===x[1];})[0];if(!t)return;select(t);setRaw(true,JSON.stringify(x[2],null,2));
  // Outside the demo a write example only fills the form: it would add fake data to the owner's real log.
  if(isWrite(t)&&!DEMO){var w=$("wnote");w.hidden=false;w.textContent="This example writes to your real log. Nothing is sent yet: check or edit the values, then press Run. Delete it later with delete_entry.";$("run").focus();return;}
  // Stacked layout (phones): the result is far below, so bring it into view.
  var p=go();if(p&&window.matchMedia("(max-width:900px)").matches)p.then(function(){$("result").closest("section").scrollIntoView({block:"start"});});}
function drawList(){var q=$("q").value.trim().toLowerCase(),ul=clear($("tools"));
  var shown=tools.filter(function(t){return!q||t.name.toLowerCase().indexOf(q)>=0||(t.description||"").toLowerCase().indexOf(q)>=0;});
  $("count").textContent=(q?shown.length+" of ":"")+tools.length+(tools.length===1?" tool":" tools");
  if(!shown.length)ul.appendChild(el("div",{class:"empty",text:tools.length?"No tool matches":"No tools"}));
  shown.forEach(function(t){
    ul.appendChild(el("button",{type:"button",class:"ti","aria-pressed":String(cur===t),title:t.description||t.name,onclick:function(){select(t);}},[
      el("b",null,[el("i",{class:"dot",style:"background:"+(isWrite(t)?"#f2b84b":"#3ecf8e"),"aria-hidden":"true"}),t.name]),el("span",{text:(t.description||"").split(/(?<!\\be\\.g|\\bi\\.e)\\.\\s|\\n/)[0]})]));});}
$("q").addEventListener("input",drawList);
EX.forEach(function(x){$("ex").appendChild(el("button",{type:"button",class:"exb",disabled:true,onclick:function(){example(x);}},[el("i",{class:"dot",style:"background:"+(WRITE.test(x[1])?"#f2b84b":"#3ecf8e"),"aria-hidden":"true"}),x[0]]));});
function list(cursor,acc){return rpc("tools/list",cursor?{cursor:cursor}:undefined).then(function(r){record(r);
  if(!r.body||!r.body.result){show(r);throw new Error("tools/list failed");}
  acc=acc.concat(r.body.result.tools||[]);return r.body.result.nextCursor?list(r.body.result.nextCursor,acc):acc;});}
status("Connecting…");
rpc("initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"open-health web console",version:"1"}}).then(function(r){record(r);
  if(!r.body||!r.body.result){show(r);throw new Error("initialize failed (HTTP "+r.status+")");}
  var res=r.body.result;pv=res.protocolVersion;$("sv").textContent=(res.serverInfo&&res.serverInfo.name||"?")+" "+(res.serverInfo&&res.serverInfo.version||"");$("pv").textContent=pv;
  return rpc("notifications/initialized",undefined,true).then(function(n){record(n);return list(null,[]);});
}).then(function(ts){tools=ts;drawList();status("Connected");document.querySelectorAll(".exb").forEach(function(b){b.disabled=false;});show(hist[0]);document.body.dataset.ready="1";},function(e){if(hist[0]&&hist[0].status!==401)status(e.message,true);});
})();`;

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MCP console · open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}<meta name="robots" content="noindex"><style>${CSS}</style></head>
<body>{{TOPBAR}}<div class="wrap" id="console">
<div><h1>MCP console</h1><div class="sub">The same tools your AI calls at /mcp. Every run shows the real JSON-RPC request and response.</div></div>
<div class="strip" aria-label="Connection"><span>Server <b id="sv">…</b></span><span>Transport <b>Streamable HTTP</b></span><span>Endpoint <code>{{ENDPOINT}}</code></span><span>Protocol <b id="pv">…</b></span><span>Auth <b>{{AUTH}}</b></span><span id="st" role="status"></span></div>
<div class="ex" id="ex"><span class="k">Try an example:</span></div>
<div class="cols">
<section class="card" aria-label="Tools"><div class="hd"><h2 class="ct">Tools</h2><span class="k" id="count">loading…</span></div>
<input id="q" type="search" placeholder="Search tools" aria-label="Search tools" autocomplete="off"><div class="tl" id="tools"></div></section>
<div style="display:flex;flex-direction:column;gap:16px;min-width:0">
<section class="card" aria-label="Selected tool" id="detail"><div class="empty">Pick a tool from the list, or tap an example.</div></section>
<section class="card" aria-label="Result"><div class="hd"><h2 class="ct">Result</h2></div><div id="result" style="display:flex;flex-direction:column;gap:10px"><div class="empty">Nothing run yet.</div></div></section>
</div></div>
<section class="card" aria-label="History"><div class="hd"><h2 class="ct">History</h2><span class="k" id="hn"></span></div><ol class="hist" id="hist"></ol></section>
</div>
<script>${JS}</script></body></html>`;
