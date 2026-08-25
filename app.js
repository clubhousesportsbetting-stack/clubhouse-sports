let user = null;
let games = [];
let currentGame = null;
let authMode = "login";

const $ = id => document.getElementById(id);
const api = async (url, options={}) => {
  const r = await fetch(url, {headers: {"Content-Type":"application/json", ...(options.headers||{})}, ...options});
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(data.error || "Request failed.");
  return data;
};
function show(id){
  if(id==="manager" && (!user || user.role!=="OWNER")) { openAuth(); return; }
  document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));
  $(id).classList.add("active");
  window.scrollTo(0,0);
  if(id==="games") loadGames();
  if(id==="manager") loadManager();
}
function openAuth(){ $("authModal").classList.remove("hidden"); $("authMsg").textContent=""; $("authTitle").textContent=authMode==="login"?"Login":"Create Player Account"; }
function closeAuth(){ $("authModal").classList.add("hidden"); }
function toggleAuthMode(){ authMode=authMode==="login"?"register":"login"; openAuth(); $("toggleAuth").textContent=authMode==="login"?"Create player account":"Back to login"; }
async function submitAuth(){
  try{
    const endpoint=authMode==="login"?"/api/auth/login":"/api/auth/register";
    const data=await api(endpoint,{method:"POST",body:JSON.stringify({username:$("authUser").value,password:$("authPass").value})});
    if(authMode==="register"){
      authMode="login"; $("authMsg").textContent="Account created. Log in with your new account."; return;
    }
    user=data.user; closeAuth(); updateAccount(); await loadGames();
    if(user.role==="OWNER") show("manager");
  }catch(e){$("authMsg").textContent=e.message;}
}
async function logout(){ await api("/api/auth/logout",{method:"POST"}); user=null; updateAccount(); show("home"); }
function updateAccount(){
  $("userLabel").textContent=user ? `${user.role==="OWNER"?"👑 ":""}${user.username}` : "Guest";
  $("authBtn").textContent=user?"Logout":"Login";
  $("authBtn").onclick=user?logout:openAuth;
  $("managerNav").classList.toggle("hidden", !(user&&user.role==="OWNER"));
}
async function boot(){
  try{user=(await api("/api/auth/me")).user;}catch{}
  updateAccount(); await loadGames();
}
async function loadGames(){
  try{
    const data=await api("/api/games"); games=data.games;
    $("gameCount").textContent=games.length; $("openCount").textContent=games.filter(g=>g.status==="OPEN").length;
    renderGames();
    if(user?.role==="OWNER") loadManager();
  }catch(e){ $("gameList").innerHTML=`<div class="empty">${e.message} <button class="primary" onclick="openAuth()">Login</button></div>`; }
}
function renderGames(){
  const list=$("gameList"); list.innerHTML="";
  $("gameEmpty").classList.toggle("hidden",games.length>0);
  games.forEach(g=>{
    const taken=g.squares.filter(s=>s.playerId).length;
    const el=document.createElement("article"); el.className="gameCard";
    el.innerHTML=`<div class="gameBadge">${g.type==="NFL"?"🏈":"🎓"} ${g.type}</div><h3>${esc(g.team1)} <span>VS</span> ${esc(g.team2)}</h3><div class="gameMeta"><span>${g.status}</span><span>${taken}/100 claimed</span><span>$${g.price}/square</span></div><button class="primary" onclick="openGame('${g.id}')">OPEN GAME</button>`;
    list.appendChild(el);
  });
}
async function openGame(id){
  if(!user){openAuth();return;}
  try{currentGame=(await api("/api/games/"+id)).game; renderGame(); show("game");}catch(e){alert(e.message);}
}
function renderGame(){
  const g=currentGame;
  $("gameType").textContent=g.type; $("matchup").textContent=`${g.team1} VS ${g.team2}`;
  $("gameStatus").textContent=`${g.status} • ${g.squares.filter(s=>s.playerId).length}/100 squares claimed`;
  $("team1").textContent=g.team1; $("team2").textContent=g.team2;
  $("priceView").textContent="$"+g.price; $("codeView").textContent=g.code;
  $("numbersState").textContent=g.numbersDrawn?"Drawn":"Not drawn";
  $("topNumbers").innerHTML=g.numbersDrawn?g.numbersTop.map(n=>`<span>${n}</span>`).join(""):"";
  const board=$("board"); board.innerHTML="";
  g.squares.forEach(s=>{
    const b=document.createElement("button"); b.className="square";
    if(s.playerId) b.classList.add(s.playerId===user?.id?"mine":"taken");
    b.textContent=s.playerName||"";
    b.title=s.playerName||"Available";
    b.onclick=()=>claimSquare(s.index);
    b.disabled=(g.status!=="OPEN" && s.playerId!==user?.id) || (user?.role==="OWNER");
    board.appendChild(b);
  });
  const score=g.scores;
  $("scoreView").innerHTML=["q1","q2","q3","final"].map(q=>`<div><b>${q.toUpperCase()}</b><span>${score[q][0]}</span><span>${score[q][1]}</span></div>`).join("");
}
async function claimSquare(index){
  if(!user){openAuth();return;}
  if(user.role==="OWNER"){alert("Owner accounts manage the game; player accounts claim squares.");return;}
  try{currentGame=(await api(`/api/games/${currentGame.id}/claim`,{method:"POST",body:JSON.stringify({index})})).game;renderGame();}catch(e){alert(e.message);}
}
async function createGame(){
  try{
    const data=await api("/api/games",{method:"POST",body:JSON.stringify({
      type:$("newType").value,team1:$("newTeam1").value,team2:$("newTeam2").value,price:$("newPrice").value
    })});
    $("newTeam1").value=""; $("newTeam2").value="";
    await loadGames(); await loadManager(); openGame(data.game.id);
  }catch(e){alert(e.message);}
}
async function loadManager(){
  if(!user||user.role!=="OWNER")return;
  const list=$("managerGames"); list.innerHTML="";
  games.forEach(g=>{
    const el=document.createElement("div"); el.className="managerRow";
    el.innerHTML=`<div><b>${esc(g.team1)} vs ${esc(g.team2)}</b><small>Code ${g.code} • ${g.squares.filter(s=>s.playerId).length}/100 claimed</small></div>
    <div class="actions"><button onclick="managerDraw('${g.id}')">🎲 Draw</button><button onclick="managerScores('${g.id}')">📊 Scores</button><button onclick="managerLock('${g.id}','${g.status==='OPEN'?'LOCKED':'OPEN'}')">${g.status==='OPEN'?'🔒 Lock':'🔓 Open'}</button><button class="danger" onclick="deleteGame('${g.id}')">Delete</button></div>`;
    list.appendChild(el);
  });
}
async function managerDraw(id){try{await api(`/api/games/${id}/draw`,{method:"POST"});await loadGames();alert("Numbers drawn and locked into the game.");}catch(e){alert(e.message);}}
async function managerLock(id,status){try{await api(`/api/games/${id}/lock`,{method:"POST",body:JSON.stringify({status})});await loadGames();}catch(e){alert(e.message);}}
async function managerScores(id){
  const g=games.find(x=>x.id===id); if(!g)return;
  const q1a=prompt("Q1 Team 1 score",g.scores.q1[0]),q1b=prompt("Q1 Team 2 score",g.scores.q1[1]);
  const q2a=prompt("Q2 Team 1 score",g.scores.q2[0]),q2b=prompt("Q2 Team 2 score",g.scores.q2[1]);
  const q3a=prompt("Q3 Team 1 score",g.scores.q3[0]),q3b=prompt("Q3 Team 2 score",g.scores.q3[1]);
  const fa=prompt("FINAL Team 1 score",g.scores.final[0]),fb=prompt("FINAL Team 2 score",g.scores.final[1]);
  try{await api(`/api/games/${id}/scores`,{method:"PATCH",body:JSON.stringify({scores:{q1:[q1a,q1b],q2:[q2a,q2b],q3:[q3a,q3b],final:[fa,fb]}})});await loadGames();}catch(e){alert(e.message);}
}
async function deleteGame(id){if(!confirm("Delete this game permanently?"))return;try{await api(`/api/games/${id}`,{method:"DELETE"});await loadGames();}catch(e){alert(e.message);}}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
boot();
