import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://yycaxmfljqzfkjukplkz.supabase.co";
const SUPABASE_KEY = "sb_publishable_Ur6yP5_7LQ-9DGmriBJIpw_zIWJiM7T";
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const $ = (id) => document.getElementById(id);
const views = ["authView", "homeView", "roomView"];
let session = null, user = null, currentRoom = null, currentRoomCode = "";
let authMode = "login", homeRooms = [], roomMembers = [], boardItems = [];
let roomChannel = null, boardChannel = null, signalChannel = null, heartbeat = null;
let localStream = null, screenStream = null, peers = new Map(), remoteStreams = new Map(), pendingCandidates = new Map(), handledSignals = new Set();
let selectedTool = "pen", drawing = false, activePoints = [], startPoint = null, draftCanvas = null, selectedImageId = null, imageDrag = null;
const imageCache = new Map();
let toastTimer = null;

function showView(name) { views.forEach(v => $(v).classList.toggle("hidden", v !== name)); }
function setConnection(online, label) { const el=$("connection"); el.classList.toggle("online",!!online); el.innerHTML = "<b></b> " + label; }
function toast(message) { const el=$("toast"); el.textContent=message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove("show"),2600); }
function setMessage(id,message,ok=false) { const el=$(id); el.textContent=message; el.style.color=ok?"#83dfb8":""; }
function initials(name="Я") { return name.trim().split(/[\s@._-]+/).filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase() || "Я"; }
function showError(error, target="homeMessage") { console.error(error); setMessage(target, error?.message || String(error)); }
function cleanName(value) { return String(value||"").trim().slice(0,40); }
const savedGuestName=()=>localStorage.getItem("doska_guest_name")||"";
const inviteAtStart=new URLSearchParams(location.search).get("room");
function showAuthMode(mode) {
  authMode=mode;
  $("accountFields").classList.toggle("hidden",!!inviteAtStart);
  $("guestFields").classList.toggle("hidden",!inviteAtStart);
  $("authForm").classList.toggle("hidden",!!inviteAtStart);
  $("guestForm").classList.toggle("hidden",!inviteAtStart);
  $("authTitle").textContent=inviteAtStart?"Вас пригласили на доску!":(mode==="signup"?"Создать аккаунт":"С возвращением!");
  $("authSubtitle").textContent=inviteAtStart?"Введите имя — регистрация не нужна.":(mode==="signup"?"Создайте аккаунт, чтобы сохранять свои комнаты.":"Войдите в аккаунт или продолжите через Google.");
  $("accountNameLabel").classList.toggle("hidden",mode!=="signup");
  $("authSubmit").textContent=mode==="signup"?"Создать аккаунт →":"Войти →";
  $("authModeLogin").classList.toggle("active",mode==="login");
  $("authModeSignup").classList.toggle("active",mode==="signup");
}
$("guestName").value=savedGuestName();
showAuthMode("login");
$("authModeLogin").addEventListener("click",()=>showAuthMode("login"));
$("authModeSignup").addEventListener("click",()=>showAuthMode("signup"));

$("authForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const email=$("authEmail").value.trim(),password=$("authPassword").value;
  const displayName=cleanName($("accountName").value);
  if(!email||!password){setMessage("authMessage","Укажите почту и пароль.");return;}
  if(authMode==="signup"&&!displayName){setMessage("authMessage","Укажите имя.");return;}
  $("authSubmit").disabled=true;$("authSubmit").textContent="Подождите…";setMessage("authMessage","");
  try{
    if(authMode==="signup"){
      const {data,error}=await supabase.auth.signUp({email,password,options:{data:{display_name:displayName}}});
      if(error)throw error;
      if(data.session) await handleSession(data.session,displayName);
      else setMessage("authMessage","Аккаунт создан. Проверьте почту и подтвердите адрес, затем войдите.",true);
    }else{
      const {data,error}=await supabase.auth.signInWithPassword({email,password});
      if(error)throw error;
      await handleSession(data.session,cleanName(data.user.user_metadata?.display_name)||email);
    }
  }catch(err){showError(err,"authMessage");}
  finally{$("authSubmit").disabled=false;showAuthMode(authMode);}
});
$("guestForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const displayName=cleanName($("guestName").value);
  if(!displayName){setMessage("authMessage","Введите имя.");return;}
  localStorage.setItem("doska_guest_name",displayName);
  $("guestSubmit").disabled=true;$("guestSubmit").textContent="Подключаем…";setMessage("authMessage","");
  try{
    let activeSession=session;
    if(!activeSession){
      const {data,error}=await supabase.auth.signInAnonymously({options:{data:{display_name:displayName}}});
      if(error)throw error;
      activeSession=data.session;
    }
    await handleSession(activeSession,displayName);
  }catch(err){
    const message=err?.message||String(err);
    if(/anonymous|disabled|not enabled/i.test(message))setMessage("authMessage","Для входа по приглашению администратору нужно один раз включить Anonymous Sign-Ins в Supabase → Authentication → Sign In / Providers → Anonymous.");
    else showError(err,"authMessage");
  }finally{$("guestSubmit").disabled=false;$("guestSubmit").innerHTML='Войти в комнату <span>→</span>';}
});
$("googleAuth").addEventListener("click",async()=>{
  setMessage("authMessage","");
  const {error}=await supabase.auth.signInWithOAuth({provider:"google",options:{redirectTo:location.origin+location.pathname}});
  if(error)showError(error,"authMessage");
});
$("logoutBtn").addEventListener("click",async()=>{await leaveRoom(false);await supabase.auth.signOut();await handleSession(null);});
async function handleSession(nextSession,displayName=savedGuestName()) {
  session=nextSession;user=nextSession?.user||null;
  if(!user){showView("authView");$("logoutBtn").classList.add("hidden");setConnection(false,"Не подключено");return;}
  $("logoutBtn").classList.remove("hidden");
  const metadata=user.user_metadata||{};
  const shownName=displayName||metadata.display_name||metadata.full_name||user.email||"Участник";
  $("userEmail").textContent=shownName;$("userAvatar").textContent=initials(shownName);
  $("displayNameCreate").value=shownName;$("displayNameJoin").value=shownName;
  setConnection(true,"Подключено");showView("homeView");
  await loadRooms();
  const invite=new URLSearchParams(location.search).get("room");
  if(invite){
    history.replaceState({}, "", location.pathname+location.hash);
    await joinRoomByCode(invite,shownName);
  }
}
supabase.auth.onAuthStateChange((_event,next)=>{session=next;user=next?.user||null;});
const {data:initialAuth}=await supabase.auth.getSession();
if(initialAuth?.session) await handleSession(initialAuth.session);

async function loadRooms() {
  setMessage("homeMessage","");
  const {data:members,error:mErr}=await supabase.from("doska_room_members").select("room_id,display_name").eq("user_id",user.id).order("joined_at",{ascending:false});
  if(mErr) throw mErr;
  const ids=[...new Set((members||[]).map(x=>x.room_id))];
  if(!ids.length){homeRooms=[];renderRooms();return;}
  const {data:rooms,error}=await supabase.from("doska_rooms").select("id,name,invite_code,created_at").in("id",ids).order("created_at",{ascending:false});
  if(error) throw error;
  homeRooms=rooms||[];renderRooms();
}
function renderRooms() {
  $("roomCount").textContent=homeRooms.length+" комнат";
  const list=$("roomList");
  if(!homeRooms.length){list.innerHTML='<div class="empty-state">Пока нет комнат. Создайте первую!</div>';return;}
  list.innerHTML=homeRooms.map(r=>'<article class="room-card" data-room="'+r.id+'"><h3>'+escapeHtml(r.name)+'</h3><p>Код: '+escapeHtml(r.invite_code)+' · Открыть комнату →</p></article>').join("");
  list.querySelectorAll("[data-room]").forEach(el=>el.addEventListener("click",()=>openRoom(homeRooms.find(r=>r.id===el.dataset.room))));
}
function escapeHtml(value=""){return String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}

$("createRoomForm").addEventListener("submit",async e=>{
  e.preventDefault();setMessage("homeMessage","");
  try {
    const name=$("roomName").value.trim(), display=cleanName($("displayNameCreate").value||savedGuestName());
    const {data,error}=await supabase.rpc("doska_create_room",{p_name:name,p_display_name:display});
    if(error) throw error;
    const created=Array.isArray(data)?data[0]:data;
    $("roomName").value="";await openRoom({id:created.room_id,name,invite_code:created.invite_code});
  } catch(err){showError(err);}
});
async function joinRoomByCode(code,displayName=savedGuestName()){
  setMessage("homeMessage","");
  const cleanCode=String(code||"").trim().toUpperCase();
  const display=cleanName(displayName);
  if(!cleanCode||!display)throw new Error("Нужны код комнаты и имя.");
  const {data:roomId,error}=await supabase.rpc("doska_join_room",{p_invite_code:cleanCode,p_display_name:display});
  if(error)throw error;
  const {data:room,error:roomError}=await supabase.from("doska_rooms").select("id,name,invite_code").eq("id",roomId).single();
  if(roomError)throw roomError;
  $("inviteCode").value="";await openRoom(room);
}
$("joinRoomForm").addEventListener("submit",async e=>{
  e.preventDefault();
  try{await joinRoomByCode($("inviteCode").value,$("displayNameJoin").value||savedGuestName());}
  catch(err){showError(err);}
});

async function openRoom(room) {
  if(!room) return;
  await leaveRoom(false);
  currentRoom=room;currentRoomCode=room.invite_code;
  $("activeRoomName").textContent=room.name;$("roomCodeLabel").textContent="Код приглашения: "+room.invite_code;
  showView("roomView");setConnection(true,"В комнате");
  await refreshMembers();
  await loadBoard();
  await startMedia();
  startHeartbeat();
  await setupSignaling();
  await subscribeRoom();
  for(const member of roomMembers) if(member.user_id!==user.id) createOffer(member.user_id);
  resizeCanvas();renderBoard();
}
$("backHome").addEventListener("click",async()=>{await leaveRoom();showView("homeView");await loadRooms();});
$("copyInvite").addEventListener("click",copyInvite);$("copyInviteSide").addEventListener("click",copyInvite);
async function copyInvite(){
  const url=new URL(location.href);url.searchParams.set("room",currentRoomCode);
  try{await navigator.clipboard.writeText(url.toString());toast("Ссылка-приглашение скопирована");}
  catch{toast("Код комнаты: "+currentRoomCode);}
}

async function refreshMembers() {
  const {data,error}=await supabase.from("doska_room_members").select("user_id,display_name,last_seen_at").eq("room_id",currentRoom.id).gt("last_seen_at",new Date(Date.now()-120000).toISOString()).order("joined_at");
  if(error) throw error;
  roomMembers=data||[];renderMembers();
}
function renderMembers() {
  $("memberCount").textContent=roomMembers.length;$("participantCount").textContent=roomMembers.length+"/12";
  $("memberList").innerHTML=roomMembers.map(m=>'<div class="member"><span class="avatar">'+escapeHtml(initials(m.display_name))+'</span><span>'+escapeHtml(m.display_name)+(m.user_id===user.id?" (вы)":"")+'</span><small>● онлайн</small></div>').join("");
  const grid=$("videoGrid");
  for(const m of roomMembers){if(m.user_id===user.id)continue;ensureVideoTile(m.user_id,m.display_name);}
  [...grid.querySelectorAll("[data-peer]")].forEach(el=>{if(!roomMembers.some(m=>m.user_id===el.dataset.peer))el.remove();});
}
function ensureVideoTile(peerId,name) {
  const grid=$("videoGrid");let tile=grid.querySelector('[data-peer="'+peerId+'"]');
  if(!tile){tile=document.createElement("div");tile.className="video-tile";tile.dataset.peer=peerId;tile.innerHTML='<video autoplay playsinline></video><span class="video-name"></span><span class="video-placeholder">◉</span>';grid.append(tile);}
  tile.querySelector(".video-name").textContent=name||"Участник";
  const video=tile.querySelector("video");if(remoteStreams.has(peerId)){video.srcObject=remoteStreams.get(peerId);tile.classList.add("has-video");}
}

async function startMedia() {
  try {
    localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:{width:{ideal:640},height:{ideal:480},facingMode:"user"}});
    $("localVideo").srcObject=localStream;$("videoGrid").querySelector(".self-tile").classList.add("has-video");
  } catch(err) {
    console.warn("Camera/microphone unavailable",err);
    try {localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});}
    catch {toast("Камера и микрофон не включены. Разрешите доступ в настройках браузера.");}
  }
}
function createPeer(peerId) {
  if(peers.has(peerId)) return peers.get(peerId);
  const pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun1.l.google.com:19302"}]});
  peers.set(peerId,pc);
  if(localStream) localStream.getTracks().forEach(track=>pc.addTrack(track,localStream));
  else {pc.addTransceiver("audio",{direction:"recvonly"});pc.addTransceiver("video",{direction:"recvonly"});}
  pc.onicecandidate=e=>{if(e.candidate)sendSignal(peerId,{type:"candidate",candidate:e.candidate.toJSON()});};
  pc.ontrack=e=>{const stream=e.streams[0];if(stream){remoteStreams.set(peerId,stream);const member=roomMembers.find(m=>m.user_id===peerId);ensureVideoTile(peerId,member?.display_name);}};
  pc.onconnectionstatechange=()=>{if(["failed","closed"].includes(pc.connectionState)){pc.close();peers.delete(peerId);remoteStreams.delete(peerId);const tile=$("videoGrid").querySelector('[data-peer="'+peerId+'"]');if(tile)tile.classList.remove("has-video");}};
  return pc;
}
async function createOffer(peerId) {
  try{const pc=createPeer(peerId);const offer=await pc.createOffer();await pc.setLocalDescription(offer);await sendSignal(peerId,{type:"offer",description:pc.localDescription.toJSON()});}
  catch(e){console.warn("Offer failed",e);}
}
async function sendSignal(peerId,signal) {
  if(!currentRoom||!user)return;
  const {error}=await supabase.from("doska_signals").insert({room_id:currentRoom.id,from_user:user.id,to_user:peerId,signal});
  if(error)console.warn("Signal error",error.message);
}
async function flushCandidates(peerId,pc) {
  const queued=pendingCandidates.get(peerId)||[];
  for(const candidate of queued){try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(e){console.warn("ICE candidate",e);}}
  pendingCandidates.delete(peerId);
  const localQueued=pc._pendingCandidates||[];
  for(const candidate of localQueued){try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(e){console.warn("ICE candidate",e);}}
  pc._pendingCandidates=[];
}
async function handleSignalRow(row) {
  if(!row||row.room_id!==currentRoom?.id||handledSignals.has(row.id))return;
  handledSignals.add(row.id);
  try{
    const s=row.signal;let pc=peers.get(row.from_user);
    if(s.type==="offer"){
      pc=createPeer(row.from_user);
      await pc.setRemoteDescription(new RTCSessionDescription(s.description));
      await flushCandidates(row.from_user,pc);
      const answer=await pc.createAnswer();await pc.setLocalDescription(answer);
      await sendSignal(row.from_user,{type:"answer",description:pc.localDescription.toJSON()});
    } else if(s.type==="answer"&&pc){
      await pc.setRemoteDescription(new RTCSessionDescription(s.description));
      await flushCandidates(row.from_user,pc);
    } else if(s.type==="candidate"){
      if(pc&&pc.remoteDescription)await pc.addIceCandidate(new RTCIceCandidate(s.candidate));
      else if(pc){pc._pendingCandidates??=[];pc._pendingCandidates.push(s.candidate);}
      else {const queue=pendingCandidates.get(row.from_user)||[];queue.push(s.candidate);pendingCandidates.set(row.from_user,queue);}
    }
  }catch(e){console.warn("Signal handling",e);}
  await supabase.from("doska_signals").delete().eq("id",row.id);
}
async function setupSignaling() {
  await new Promise(resolve=>{
    signalChannel=supabase.channel("doska-signals-"+currentRoom.id+"-"+user.id)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"doska_signals",filter:"to_user=eq."+user.id},payload=>handleSignalRow(payload.new))
      .subscribe(status=>{if(status==="SUBSCRIBED")resolve();});
  });
  const {data,error}=await supabase.from("doska_signals").select("*").eq("room_id",currentRoom.id).eq("to_user",user.id);
  if(!error)for(const row of data||[])await handleSignalRow(row);
}
async function subscribeRoom() {
  await new Promise(resolve=>{
    roomChannel=supabase.channel("doska-room-"+currentRoom.id)
      .on("postgres_changes",{event:"*",schema:"public",table:"doska_room_members",filter:"room_id=eq."+currentRoom.id},async payload=>{
        await refreshMembers();
      }).subscribe(status=>{if(status==="SUBSCRIBED")resolve();});
  });
  boardChannel=supabase.channel("doska-board-"+currentRoom.id)
    .on("postgres_changes",{event:"INSERT",schema:"public",table:"doska_board_items",filter:"room_id=eq."+currentRoom.id},payload=>{
      if(!boardItems.some(x=>x.id===payload.new.id)){boardItems.push(payload.new);renderBoard();}
    })
    .on("postgres_changes",{event:"UPDATE",schema:"public",table:"doska_board_items",filter:"room_id=eq."+currentRoom.id},payload=>{
      boardItems=boardItems.map(x=>x.id===payload.new.id?payload.new:x);renderBoard();
    })
    .on("postgres_changes",{event:"DELETE",schema:"public",table:"doska_board_items",filter:"room_id=eq."+currentRoom.id},payload=>{
      boardItems=boardItems.filter(x=>x.id!==payload.old.id);renderBoard();
    }).subscribe();
}
function startHeartbeat() {
  clearInterval(heartbeat);
  const beat=()=>supabase.rpc("doska_touch_presence",{p_room_id:currentRoom.id});
  beat();heartbeat=setInterval(beat,20000);
}

async function loadBoard() {
  const {data,error}=await supabase.from("doska_board_items").select("*").eq("room_id",currentRoom.id).order("z_index").order("created_at");
  if(error)throw error;boardItems=data||[];renderBoard();
}
const canvas=$("boardCanvas"),ctx=canvas.getContext("2d");
function resizeCanvas() {
  const rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const dpr=Math.min(window.devicePixelRatio||1,2);canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);renderBoard();
}
window.addEventListener("resize",resizeCanvas);
function pointFromEvent(e){const r=canvas.getBoundingClientRect();return{x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height};}
function drawStroke(points,color,width,erase=false) {
  if(!points||points.length<1)return;const w=canvas.clientWidth,h=canvas.clientHeight;
  ctx.save();ctx.strokeStyle=erase?"#f5f6fa":color;ctx.fillStyle=erase?"#f5f6fa":color;ctx.lineWidth=width;ctx.lineCap="round";ctx.lineJoin="round";
  if(points.length===1){ctx.beginPath();ctx.arc(points[0].x*w,points[0].y*h,width/2,0,Math.PI*2);ctx.fill();}
  else{ctx.beginPath();ctx.moveTo(points[0].x*w,points[0].y*h);for(let i=1;i<points.length;i++)ctx.lineTo(points[i].x*w,points[i].y*h);ctx.stroke();}
  ctx.restore();
}
function renderBoard() {
  if(!canvas.width)return;const dpr=Math.min(window.devicePixelRatio||1,2),w=canvas.clientWidth,h=canvas.clientHeight;
  ctx.clearRect(0,0,canvas.width/dpr,canvas.height/dpr);
  for(const item of boardItems){const p=item.payload||{};
    if(item.item_type==="stroke")drawStroke(p.points,p.color||"#26324a",p.width||4,p.erase);
    if(item.item_type==="image"){let img=imageCache.get(item.id);if(!img){img=new Image();img.onload=()=>renderBoard();img.src=p.dataUrl;imageCache.set(item.id,img);}if(img.complete&&img.naturalWidth){ctx.drawImage(img,p.x*w,p.y*h,p.w*w,p.h*h);if(selectedImageId===item.id){ctx.save();ctx.strokeStyle="#657cff";ctx.lineWidth=2;ctx.setLineDash([6,4]);ctx.strokeRect(p.x*w,p.y*h,p.w*w,p.h*h);ctx.setLineDash([]);ctx.fillStyle="#657cff";ctx.fillRect((p.x+p.w)*w-7,(p.y+p.h)*h-7,14,14);ctx.restore();}}}
    if(item.item_type==="rect"){ctx.strokeStyle=p.color||"#26324a";ctx.lineWidth=p.width||3;ctx.strokeRect(p.x*w,p.y*h,p.w*w,p.h*h);}
    if(item.item_type==="text"||item.item_type==="sticky"){
      const x=p.x*w,y=p.y*h;
      if(item.item_type==="sticky"){ctx.fillStyle=p.bg||"#fff0a8";ctx.fillRect(x,y,Math.max(130,(p.text||"").length*7),78);ctx.fillStyle="#333";}
      else ctx.fillStyle=p.color||"#26324a";
      ctx.font=(p.size||20)+"px Manrope, sans-serif";ctx.textBaseline="top";
      String(p.text||"").split("
").forEach((line,i)=>ctx.fillText(line,x+ (item.item_type==="sticky"?10:0),y+(item.item_type==="sticky"?10:0)+i*25));
    }
  }
  if(drawing&&activePoints.length)drawStroke(activePoints,$("penColor").value,Number($("penWidth").value),selectedTool==="eraser");
  $("boardItemCount").textContent=boardItems.length+" объектов";$("boardHint").style.display=boardItems.length?"none":"block";
}
async function saveItem(type,payload) {
  const {data,error}=await supabase.from("doska_board_items").insert({room_id:currentRoom.id,created_by:user.id,item_type:type,payload}).select().single();
  if(error){toast("Не удалось сохранить: "+error.message);return;}
  if(!boardItems.some(x=>x.id===data.id)){boardItems.push(data);renderBoard();}
}
canvas.addEventListener("pointerdown",e=>{
  if(!currentRoom)return;canvas.setPointerCapture(e.pointerId);const p=pointFromEvent(e);
  const hit=boardItems.slice().reverse().find(it=>it.item_type==="image"&&p.x>=it.payload.x&&p.x<=it.payload.x+it.payload.w&&p.y>=it.payload.y&&p.y<=it.payload.y+it.payload.h);
  if(hit){selectedImageId=hit.id;$("deleteSelected").disabled=false;const q=hit.payload,nearHandle=Math.abs(p.x-(q.x+q.w))<.035&&Math.abs(p.y-(q.y+q.h))<.035;imageDrag={id:hit.id,mode:nearHandle?"resize":"move",start:p,original:{...q}};renderBoard();return;}
  selectedImageId=null;$("deleteSelected").disabled=true;imageDrag=null;
  if(selectedTool==="text"||selectedTool==="sticky"){
    const text=prompt(selectedTool==="sticky"?"Текст заметки:":"Введите текст:");
    if(text?.trim())saveItem(selectedTool==="sticky"?"sticky":"text",{x:p.x,y:p.y,text:text.trim().slice(0,500),color:$("penColor").value,size:20});
    return;
  }
  drawing=true;startPoint=p;activePoints=[p];draftCanvas={};
});
canvas.addEventListener("pointermove",e=>{
  const p=pointFromEvent(e);if(imageDrag){const dx=p.x-imageDrag.start.x,dy=p.y-imageDrag.start.y,it=boardItems.find(x=>x.id===imageDrag.id);if(it){const q=imageDrag.original;it.payload={...q,...(imageDrag.mode==="resize"?{w:Math.max(.04,q.w+dx),h:Math.max(.04,q.h+dy)}:{x:Math.max(0,Math.min(1-q.w,q.x+dx)),y:Math.max(0,Math.min(1-q.h,q.y+dy))})};renderBoard();}return;}
  if(!drawing)return;
  if(selectedTool==="rect"){draftCanvas={x:startPoint.x,y:startPoint.y,w:p.x-startPoint.x,h:p.y-startPoint.y};renderBoard();}
  else{activePoints.push(p);renderBoard();}
});
canvas.addEventListener("pointerup",async e=>{
  if(imageDrag){const it=boardItems.find(x=>x.id===imageDrag.id);imageDrag=null;if(it){const {error}=await supabase.from("doska_board_items").update({payload:it.payload}).eq("id",it.id);if(error)toast("Не удалось сохранить размер/положение: "+error.message);}renderBoard();return;}
  if(!drawing)return;drawing=false;
  if(selectedTool==="rect"){
    const p=pointFromEvent(e),rect={x:startPoint.x,y:startPoint.y,w:p.x-startPoint.x,h:p.y-startPoint.y};
    if(Math.abs(rect.w)>.005&&Math.abs(rect.h)>.005)await saveItem("rect",{...rect,color:$("penColor").value,width:Number($("penWidth").value)});
  } else if(activePoints.length) await saveItem("stroke",{points:activePoints,color:$("penColor").value,width:Number($("penWidth").value),erase:selectedTool==="eraser"});
  activePoints=[];startPoint=null;draftCanvas=null;renderBoard();
});
canvas.addEventListener("pointercancel",()=>{drawing=false;activePoints=[];renderBoard();});
document.querySelectorAll("[data-tool]").forEach(btn=>btn.addEventListener("click",()=>{selectedTool=btn.dataset.tool;document.querySelectorAll("[data-tool]").forEach(b=>b.classList.toggle("active",b===btn));canvas.style.cursor=selectedTool==="text"||selectedTool==="sticky"?"text":"crosshair";}));
$("penWidth").addEventListener("input",()=>{$("widthValue").textContent=$("penWidth").value;});
$("addImageBtn").addEventListener("click",()=>$("imageFile").click());
$("imageFile").addEventListener("change",async()=>{const file=$("imageFile").files?.[0];if(!file)return;if(!file.type.startsWith("image/")){toast("Выберите файл изображения");return;}if(file.size>12*1024*1024){toast("Изображение слишком большое (максимум 12 МБ)");$("imageFile").value="";return;}try{const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});const img=new Image();img.onload=async()=>{const scale=Math.min(1,1400/img.width,1000/img.height);const cv=document.createElement("canvas");cv.width=Math.round(img.width*scale);cv.height=Math.round(img.height*scale);cv.getContext("2d").drawImage(img,0,0,cv.width,cv.height);const compressed=cv.toDataURL("image/jpeg",.82);const w=Math.min(.65,cv.width/Math.max(cv.width,cv.height)*.65),h=Math.min(.65,cv.height/Math.max(cv.width,cv.height)*.65);await saveItem("image",{dataUrl:compressed,x:.08,y:.08,w,h});};img.onerror=()=>toast("Не удалось открыть изображение");img.src=dataUrl;}catch(err){toast("Не удалось загрузить изображение");}finally{$("imageFile").value="";}});
$("deleteSelected").addEventListener("click",async()=>{if(!selectedImageId)return;const id=selectedImageId;const {error}=await supabase.from("doska_board_items").delete().eq("id",id);if(error){toast("Не удалось удалить: "+error.message);return;}boardItems=boardItems.filter(x=>x.id!==id);imageCache.delete(id);selectedImageId=null;$("deleteSelected").disabled=true;renderBoard();});
$("fullscreenBoard").addEventListener("click",async()=>{const panel=$("roomView");try{if(!document.fullscreenElement){await panel.requestFullscreen();$("fullscreenBoard").textContent="⛶";}else await document.exitFullscreen();}catch(e){toast("Полноэкранный режим недоступен");}});
document.addEventListener("fullscreenchange",()=>{document.body.classList.toggle("board-fullscreen",!!document.fullscreenElement);setTimeout(resizeCanvas,80);});

$("clearBoard").addEventListener("click",async()=>{
  if(!confirm("Очистить доску для всех участников?"))return;
  const {error}=await supabase.from("doska_board_items").delete().eq("room_id",currentRoom.id);
  if(error)toast(error.message);else{boardItems=[];renderBoard();toast("Доска очищена");}
});

$("micBtn").addEventListener("click",()=>{
  const tracks=localStream?.getAudioTracks()||[];if(!tracks.length){toast("Микрофон недоступен");return;}
  const on=!tracks[0].enabled;tracks.forEach(t=>t.enabled=on);$("micBtn").classList.toggle("off",!on);$("micBtn").textContent=on?"♩":"×";
});
$("cameraBtn").addEventListener("click",async()=>{
  try{
    if(!localStream)localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});
    let tracks=localStream.getVideoTracks();
    if(!tracks.length){const extra=await navigator.mediaDevices.getUserMedia({video:true});extra.getVideoTracks().forEach(t=>{localStream.addTrack(t);peers.forEach(pc=>pc.addTrack(t,localStream));});tracks=localStream.getVideoTracks();}
    const on=!tracks[0].enabled;tracks.forEach(t=>t.enabled=on);$("localVideo").srcObject=localStream;$("cameraBtn").classList.toggle("off",!on);
  }catch(e){toast("Не удалось включить камеру");}
});
$("screenBtn").addEventListener("click",async()=>{
  try{
    if(screenStream){screenStream.getTracks().forEach(t=>t.stop());screenStream=null;$("screenBtn").classList.remove("off");return;}
    screenStream=await navigator.mediaDevices.getDisplayMedia({video:true});
    const track=screenStream.getVideoTracks()[0];
    peers.forEach(pc=>{const sender=pc.getSenders().find(s=>s.track?.kind==="video");if(sender)sender.replaceTrack(track);});
    $("localVideo").srcObject=screenStream;$("screenBtn").classList.add("off");
    track.onended=()=>{const cam=localStream?.getVideoTracks()[0];peers.forEach(pc=>{const sender=pc.getSenders().find(s=>s.track?.kind==="video");if(sender&&cam)sender.replaceTrack(cam);});$("localVideo").srcObject=localStream;$("screenBtn").classList.remove("off");screenStream=null;};
  }catch(e){toast("Демонстрация экрана недоступна в этом браузере");}
});
$("leaveCallBtn").addEventListener("click",async()=>{await leaveRoom();showView("homeView");await loadRooms();});

async function leaveRoom(refresh=true) {
  clearInterval(heartbeat);heartbeat=null;
  [roomChannel,boardChannel,signalChannel].forEach(ch=>{if(ch)supabase.removeChannel(ch);});
  roomChannel=boardChannel=signalChannel=null;
  peers.forEach(pc=>pc.close());peers.clear();remoteStreams.clear();pendingCandidates.clear();handledSignals.clear();
  if(localStream)localStream.getTracks().forEach(t=>t.stop());localStream=null;
  if(screenStream)screenStream.getTracks().forEach(t=>t.stop());screenStream=null;
  $("localVideo").srcObject=null;$("videoGrid").innerHTML='<div class="video-tile self-tile"><video id="localVideo" autoplay playsinline muted></video><span class="video-name">Вы</span><span class="video-placeholder">◉</span></div>';
  currentRoom=null;roomMembers=[];boardItems=[];
  if(refresh&&user)await loadRooms();
}

window.addEventListener("beforeunload",()=>{clearInterval(heartbeat);peers.forEach(pc=>pc.close());});
