window._sgScriptLoaded = true;
"use strict";

/* ── State ──────────────────────────────────────── */
const S = {
  user: null, contacts: [], sosId: null,
  walkId: null, walkTotal: 0, walkElapsed: 0, walkInterval: null, walkSosTimer: null,
  callInterval: null, callSecs: 0,
  recognition: null, listening: false,
  triggerWord: "help", callerName: "Mom",
  loc: null, hbTimer: null,
  mainMap: null, userMarker: null, destMarker: null, routeLayer: null,
  miniMap: null, miniMarker: null,
};

/* ── Boot ───────────────────────────────────────── */
document.addEventListener("DOMContentLoaded", () => {
  const saved = lsGet("sg_u");
  if (saved) { S.user = saved; enterApp(); } else showScreen("authScreen");
  watchLoc();
});

/* ── Utils ──────────────────────────────────────── */
const $ = id => document.getElementById(id);
const esc = s => String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const digits = s => String(s||"").replace(/\D/g,"");

function lsGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function lsSet(k,v){ localStorage.setItem(k, JSON.stringify(v)); }

let _tt;
function toast(msg, type="info", ms=3200) {
  const el = $("toast"); if(!el) return;
  el.textContent = msg;
  el.className = `toast show ${type==="success"?"ok":type==="error"?"bad":"info"}`;
  clearTimeout(_tt); _tt = setTimeout(() => el.classList.remove("show"), ms);
}

function showScreen(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
  const el = $(id); if(el) el.classList.add("active");
}

/* ── Validation ─────────────────────────────────── */
function is10Digit(val) { return digits(val).length === 10; }

/* ── API ────────────────────────────────────────── */
async function api(endpoint, method="GET", body=null) {
  const h = { "Content-Type": "application/json" };
  if (S.user?.token) h["Authorization"] = `Bearer ${S.user.token}`;
  try {
    const r = await fetch(endpoint, {
      method,
      headers: h,
      body: body ? JSON.stringify(body) : null
    });
    const data = await r.json();
    return { ok: r.ok, data };
  } catch(e) {
    console.error("API error:", e);
    return { ok: false, data: { message: "Network error — check connection" } };
  }
}

/* ══════════════════════════════════
   AUTH
══════════════════════════════════ */
function switchTab(tab) {
  $("tabLogin").classList.toggle("active", tab==="login");
  $("tabReg").classList.toggle("active",   tab==="register");
  $("loginForm").style.display    = tab==="login"    ? "" : "none";
  $("registerForm").style.display = tab==="register" ? "" : "none";
}

async function doLogin() {
  const phone = $("lPhone").value.trim();
  const pin   = $("lPin").value.trim();
  if (!phone || !pin) { toast("Enter your phone number and PIN", "error"); return; }
  if (!is10Digit(phone)) { toast("Please enter a valid 10-digit phone number", "error"); return; }
  const { ok, data } = await api("/api/auth/login","POST",{phone,pin});
  if (ok) {
    S.user = { user_id: data.user_id, name: data.name, token: data.token };
    lsSet("sg_u", S.user);
    enterApp();
  } else {
    toast(data.message || "Login failed — check your details", "error");
  }
}

async function doRegister() {
  const name  = $("rName").value.trim();
  const phone = $("rPhone").value.trim();
  const pin   = $("rPin").value.trim();
  if (!name || !phone || !pin) { toast("All fields are required", "error"); return; }
  if (!is10Digit(phone)) { toast("Please enter a valid 10-digit phone number", "error"); return; }
  if (pin.length < 4) { toast("PIN must be at least 4 digits", "error"); return; }
  const { ok, data } = await api("/api/auth/register","POST",{name,phone,pin});
  if (ok) {
    S.user = { user_id: data.user_id, name: data.name, token: data.token };
    lsSet("sg_u", S.user);
    enterApp();
    toast(`Welcome, ${data.name}! You're now protected 💗`, "success", 4000);
  } else {
    toast(data.message || "Registration failed", "error");
  }
}

function doLogout() {
  stopVoice(); clearInterval(S.hbTimer);
  S.user = null; localStorage.removeItem("sg_u");
  showScreen("authScreen");
}

async function enterApp() {
  showScreen("homeScreen");
  const firstName = (S.user.name || "").split(" ")[0];
  $("hdrGreet").textContent = `Hi, ${firstName} 💗`;
  await Promise.all([fetchContacts(), fetchTrigger()]);
}

/* ── GPS ────────────────────────────────────────── */
function watchLoc() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(
    pos => {
      S.loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
      if (S.user) api("/api/location/update","POST",S.loc).catch(()=>{});
      if (S.mainMap) placeMarker(S.mainMap, S.loc.lat, S.loc.lng, "main");
      if (S.miniMap)  placeMarker(S.miniMap, S.loc.lat, S.loc.lng, "mini");
    },
    e => console.warn("Geo:", e.message),
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 12000 }
  );
}

/* ══════════════════════════════════
   CONTACTS
══════════════════════════════════ */
async function fetchContacts() {
  const { ok, data } = await api("/api/contacts");
  S.contacts = ok ? data.contacts : (lsGet("sg_c") || []);
  if (ok) lsSet("sg_c", S.contacts);
  renderContacts();
}

function renderContacts() {
  const el = $("contactList"); if (!el) return;
  if (!S.contacts.length) {
    el.innerHTML = `<p class="empty-hint">No contacts yet — add someone who can help 💗</p>`;
    return;
  }
  el.innerHTML = S.contacts.map(c => `
    <div class="c-item" id="ci-${c.id}">
      <div class="c-av">${esc(c.name[0].toUpperCase())}</div>
      <div class="c-info">
        <div class="c-name">${esc(c.name)}</div>
        <div class="c-meta">${esc(c.relation)} · ${esc(c.number)}</div>
      </div>
      <button class="c-del" onclick="removeContact(${c.id})">✕</button>
    </div>`).join("");
}

function toggleAddForm() {
  const f = $("addForm");
  f.style.display = f.style.display === "none" ? "" : "none";
}

async function addContact() {
  const name = $("cName").value.trim();
  const rel  = $("cRel").value;
  const num  = $("cNum").value.trim();
  if (!name || !num) { toast("Name and number are required", "error"); return; }
  if (!is10Digit(num)) { toast("Please enter a valid 10-digit phone number", "error"); return; }
  const { ok, data } = await api("/api/contacts","POST",{ name, number: num, relation: rel });
  if (ok) {
    const contact = data.contact || { id: data.contact_id, name, number: digits(num), relation: rel };
    S.contacts.push(contact);
    lsSet("sg_c", S.contacts);
    renderContacts();
    $("cName").value = ""; $("cNum").value = "";
    $("addForm").style.display = "none";
    toast(`${name} added 💗`, "success");
  } else toast(data.message || "Could not add contact", "error");
}

async function removeContact(id) {
  const { ok } = await api(`/api/contacts/${id}`,"DELETE");
  if (ok) {
    S.contacts = S.contacts.filter(c => c.id != id);
    lsSet("sg_c", S.contacts);
    renderContacts();
  }
}

/* ══════════════════════════════════
   SOS
══════════════════════════════════ */
function triggerSOS(src="manual") {
  if (!S.contacts.length) { toast("Add emergency contacts first! 💗", "error", 4000); return; }
  const loc = S.loc || {};
  api("/api/sos/activate","POST",{ lat: loc.lat, lng: loc.lng, trigger: src })
    .then(({ ok, data }) => {
      if (ok) { S.sosId = data.session_id; showSOSOverlay(data); startHB(); }
      else showSOSOffline(src);
    });
  setStatus(false);
}

function showSOSOverlay({ whatsapp_links=[] }) {
  $("waLinks").innerHTML = whatsapp_links.length
    ? whatsapp_links.map(l => `<a class="wa-item" href="${l.link}" target="_blank" rel="noopener">📲 Alert ${esc(l.name)}</a>`).join("")
    : `<p style="font-size:.84rem;color:#7d4060;font-weight:600">No contacts saved yet</p>`;
  $("sosOverlay").style.display = "flex";
  document.body.style.overflow = "hidden";
}

function showSOSOffline(src) {
  const loc = S.loc || {};
  const mapLink = loc.lat ? `https://maps.google.com/?q=${loc.lat},${loc.lng}` : "Location unavailable";
  const msg = encodeURIComponent(`SOS ALERT!\n${S.user?.name||"Someone"} needs help.\nLocation: ${mapLink}\nTriggered: ${src.toUpperCase()}\nPlease respond immediately!`);
  showSOSOverlay({ whatsapp_links: S.contacts.map(c => ({ name: c.name, link: `https://wa.me/91${digits(c.number)}?text=${msg}` })) });
}

async function cancelSOS() {
  if (S.sosId) { await api("/api/sos/deactivate","POST",{ session_id: S.sosId }); S.sosId = null; }
  clearInterval(S.hbTimer);
  $("sosOverlay").style.display = "none";
  document.body.style.overflow = "";
  setStatus(true);
  toast("SOS cancelled. Stay safe! 💚", "success");
}

function startHB() {
  clearInterval(S.hbTimer);
  S.hbTimer = setInterval(() => {
    if(S.sosId) api("/api/sos/heartbeat","POST",{session_id:S.sosId}).catch(()=>{});
  }, 30000);
}

function setStatus(safe) {
  const d = $("sdot"), t = $("statusTxt"); if(!d||!t) return;
  d.className = `sdot${safe?"":" danger"}`;
  t.textContent = safe ? "Protected" : "SOS Active";
}

/* ══════════════════════════════════
   VOICE SOS
══════════════════════════════════ */
async function fetchTrigger() {
  const { ok, data } = await api("/api/trigger-word");
  if (ok) S.triggerWord = data.trigger_word;
  ["triggerDisp","triggerCurrent"].forEach(id => { const el=$(id); if(el) el.textContent = S.triggerWord; });
}

async function saveTrigger() {
  const w = $("triggerInput").value.trim().toLowerCase();
  if (!w) { toast("Enter a trigger word","error"); return; }
  const { ok, data } = await api("/api/trigger-word","POST",{word:w});
  if (ok) {
    S.triggerWord = data.trigger_word;
    ["triggerDisp","triggerCurrent"].forEach(id => { const el=$(id); if(el) el.textContent = S.triggerWord; });
    $("triggerInput").value = "";
    toast(`Trigger word: "${S.triggerWord}" 💗`, "success");
  }
}

function toggleVoice() { S.listening ? stopVoice() : startVoice(); }

function startVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast("Speech recognition not supported in this browser","error"); return; }

  S.listening = true;
  $("micBubble").classList.add("on");
  $("voiceStatus").textContent = "Listening… say your trigger word 💗";
  const btn = $("voiceBtn"); btn.textContent = "Stop Listening"; btn.style.background = "#e83050";

  function createAndStart() {
    if (!S.listening) return;
    const rec = new SR();
    rec.lang = "en-IN";
    rec.continuous = false;      // false is more reliable across browsers
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = e => {
      let txt = "";
      for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript + " ";
      txt = txt.toLowerCase();
      if (txt.includes(S.triggerWord.toLowerCase())) {
        stopVoice();
        toast(`"${S.triggerWord}" detected — SOS! 🚨`, "error", 5000);
        setTimeout(() => triggerSOS("voice"), 600);
      }
    };

    rec.onend = () => {
      // Restart after a short pause to avoid tight loop on some browsers
      if (S.listening) setTimeout(createAndStart, 250);
    };

    rec.onerror = e => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        toast("Microphone permission denied — enable it in browser settings", "error");
        stopVoice();
        return;
      }
      // For no-speech, aborted, network errors: just restart
      if (S.listening) setTimeout(createAndStart, 500);
    };

    try { rec.start(); S.recognition = rec; }
    catch(err) { if (S.listening) setTimeout(createAndStart, 800); }
  }

  createAndStart();
}

function stopVoice() {
  if (S.recognition) { S.recognition.abort(); S.recognition = null; }
  S.listening = false;
  const mb=$("micBubble"), vs=$("voiceStatus"), btn=$("voiceBtn");
  if(mb) mb.classList.remove("on");
  if(vs) vs.textContent = "Tap the button below to start";
  if(btn){ btn.textContent="Start Listening"; btn.style.background=""; }
}
function stopVoiceBack() { stopVoice(); showScreen("homeScreen"); }

/* ══════════════════════════════════
   SAFE WALK
══════════════════════════════════ */
async function startWalk() {
  const mins = parseInt($("walkMins").value)||0;
  const dest = $("walkDest").value.trim();
  if (mins<1||mins>240) { toast("Enter walk time between 1–240 minutes","error"); return; }
  const { ok, data } = await api("/api/safewalk/start","POST",{ duration_minutes:mins, destination:dest });
  if (!ok) { toast("Could not start monitoring","error"); return; }
  S.walkId=data.session_id; S.walkTotal=mins*60; S.walkElapsed=0;
  $("walkSetup").style.display="none"; $("walkActive").style.display="";
  $("walkDestTxt").textContent = dest ? `📍 Heading to: ${dest}` : "";
  updateRing();
  S.walkInterval = setInterval(() => {
    S.walkElapsed++;
    updateRing();
    if (S.walkElapsed === S.walkTotal) {
      toast("Walk time up! SOS fires in 30 min if you don't check in. 🚨","error",8000);
      // Schedule auto-SOS after 30 min grace period
      S.walkSosTimer = setTimeout(() => {
        if (S.walkId) { // still active (not checked in or cancelled)
          toast("Auto-SOS triggered — you didn't check in! 🚨","error",6000);
          triggerSOS("safe-walk-timeout");
        }
      }, 30 * 60 * 1000);
    }
  }, 1000);
  initMiniMap();
  toast(`Monitoring started for ${mins} min 💗`, "success");
}

function updateRing() {
  const rem = Math.max(S.walkTotal-S.walkElapsed,0);
  const rt=$("ringTime"), rf=$("ringFill"); if(!rt||!rf) return;
  rt.textContent = `${String(Math.floor(rem/60)).padStart(2,"0")}:${String(rem%60).padStart(2,"0")}`;
  rf.style.strokeDashoffset = 364*(1-Math.max(rem/S.walkTotal,0));
  rf.classList.remove("warn","crit");
  const frac = rem/S.walkTotal;
  if(frac<0.15) rf.classList.add("crit"); else if(frac<0.35) rf.classList.add("warn");
}

async function confirmArrival() {
  if (!S.walkId) return;
  const { ok } = await api("/api/safewalk/checkin","POST",{ session_id:S.walkId });
  if (ok) { clearInterval(S.walkInterval); toast("Safe arrival confirmed! 💚","success",5000); resetWalk(); showScreen("homeScreen"); }
  else toast("Could not confirm — try again","error");
}

async function cancelWalk() {
  if (S.walkId) await api("/api/safewalk/cancel","POST",{ session_id:S.walkId });
  clearInterval(S.walkInterval); toast("Monitoring cancelled","info"); resetWalk();
}
function cancelWalkBack() { if(S.walkId) cancelWalk(); else showScreen("homeScreen"); }

function resetWalk() {
  S.walkId=null; clearInterval(S.walkInterval); clearTimeout(S.walkSosTimer);
  S.walkSosTimer = null;
  $("walkSetup").style.display=""; $("walkActive").style.display="none";
  $("walkMins").value=""; $("walkDest").value="";
  if (S.miniMap) { S.miniMap.remove(); S.miniMap=null; S.miniMarker=null; }
  const mm=$("walkMiniMap"); if(mm) mm.innerHTML="";
}

/* ══════════════════════════════════
   MAP — Leaflet
══════════════════════════════════ */
function initMap() {
  if (!window.L) { toast("Map loading, try again","info"); return; }
  if (S.mainMap) { setTimeout(()=>S.mainMap.invalidateSize(),100); return; }
  const lat=S.loc?.lat||18.9667, lng=S.loc?.lng||72.8333;
  S.mainMap = L.map("mapDiv",{zoomControl:false}).setView([lat,lng],15);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{ attribution:'© OpenStreetMap', maxZoom:19 }).addTo(S.mainMap);
  L.control.zoom({position:"bottomright"}).addTo(S.mainMap);
  if (S.loc) placeMarker(S.mainMap, S.loc.lat, S.loc.lng, "main");
  setTimeout(()=>S.mainMap.invalidateSize(),200);
}

function initMiniMap() {
  const container=$("walkMiniMap"); if(!container||!window.L) return;
  if (S.miniMap) { S.miniMap.invalidateSize(); return; }
  const lat=S.loc?.lat||18.97, lng=S.loc?.lng||72.83;
  S.miniMap = L.map(container,{zoomControl:false,attributionControl:false,dragging:false}).setView([lat,lng],15);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19}).addTo(S.miniMap);
  placeMarker(S.miniMap, lat, lng, "mini");
  setTimeout(()=>S.miniMap.invalidateSize(),150);
}

function placeMarker(map, lat, lng, type) {
  const userIcon = L.divIcon({ className:"", iconSize:[16,16], iconAnchor:[8,8], html:`<div style="width:16px;height:16px;border-radius:50%;background:linear-gradient(135deg,#e05585,#9b6fd4);border:3px solid #fff;box-shadow:0 2px 8px rgba(224,85,133,.5)"></div>` });
  if (type==="main") {
    if (S.userMarker) S.userMarker.setLatLng([lat,lng]);
    else S.userMarker = L.marker([lat,lng],{icon:userIcon}).addTo(map).bindPopup("📍 You are here").openPopup();
  } else {
    if (S.miniMarker) S.miniMarker.setLatLng([lat,lng]);
    else S.miniMarker = L.marker([lat,lng],{icon:userIcon}).addTo(map);
  }
}

function goToMyLoc() {
  if (!S.mainMap) return;
  if (S.loc) { S.mainMap.setView([S.loc.lat,S.loc.lng],16); if(S.userMarker) S.userMarker.openPopup(); return; }
  navigator.geolocation?.getCurrentPosition(pos => {
    S.loc = { lat:pos.coords.latitude, lng:pos.coords.longitude };
    S.mainMap.setView([S.loc.lat,S.loc.lng],16);
    placeMarker(S.mainMap, S.loc.lat, S.loc.lng, "main");
  }, ()=>toast("Location permission denied","error"));
}

async function searchRoute() {
  const dest = $("mapQuery").value.trim();
  if (!dest) { toast("Enter a destination","error"); return; }
  if (!S.mainMap) initMap();
  $("mapInfo").innerHTML = `<span style="color:#7d4060;font-size:.83rem;font-weight:600">🔍 Searching "${dest}"…</span>`;
  try {
    const places = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(dest)}&format=json&limit=1`,{headers:{"Accept-Language":"en-IN,en"}}).then(r=>r.json());
    if (!places.length) { toast("Place not found. Try a more specific name.","error"); $("mapInfo").innerHTML=`<span style="font-size:.83rem;color:#7d4060;font-weight:600">Place not found 😔</span>`; return; }
    const dLat=parseFloat(places[0].lat), dLng=parseFloat(places[0].lon), dName=places[0].display_name.split(",")[0];
    if (S.destMarker) S.mainMap.removeLayer(S.destMarker);
    const pinIcon = L.divIcon({ className:"", iconSize:[20,20], iconAnchor:[10,20], html:`<div style="width:20px;height:20px;border-radius:50% 50% 50% 0;background:#9b6fd4;border:3px solid #fff;transform:rotate(-45deg);box-shadow:0 2px 8px rgba(0,0,0,.25)"></div>` });
    S.destMarker = L.marker([dLat,dLng],{icon:pinIcon}).addTo(S.mainMap).bindPopup(`<b>📍 ${dName}</b>`).openPopup();
    if (!S.loc) { S.mainMap.setView([dLat,dLng],14); $("mapInfo").innerHTML=`<span style="font-size:.83rem;color:#7d4060;font-weight:600">Allow location to see route 💗</span>`; return; }
    await drawRoute(S.loc.lat, S.loc.lng, dLat, dLng, dName);
  } catch(e) { console.error(e); toast("Map error — check internet","error"); }
}

async function drawRoute(fLat, fLng, tLat, tLng, name) {
  try {
    const data = await fetch(`https://router.project-osrm.org/route/v1/foot/${fLng},${fLat};${tLng},${tLat}?overview=full&geometries=geojson`).then(r=>r.json());
    if (data.code!=="Ok"||!data.routes.length) { $("mapInfo").innerHTML=`<span style="font-size:.83rem;color:#7d4060;font-weight:600">No route found 😔</span>`; return; }
    const route=data.routes[0], km=(route.distance/1000).toFixed(1), mins=Math.ceil(route.duration/60);
    if (S.routeLayer) S.mainMap.removeLayer(S.routeLayer);
    S.routeLayer = L.geoJSON(route.geometry,{style:{color:"#e05585",weight:5,opacity:.88,lineCap:"round",lineJoin:"round"}}).addTo(S.mainMap);
    S.mainMap.fitBounds(L.latLngBounds([fLat,fLng],[tLat,tLng]),{padding:[46,46]});
    $("mapInfo").innerHTML = `<div class="route-row"><div class="rstat"><div class="rstat-val">${km} km</div><div class="rstat-lbl">Distance</div></div><div class="rstat-div"></div><div class="rstat"><div class="rstat-val">${mins} min</div><div class="rstat-lbl">Walk time</div></div><div class="rstat-div"></div><div class="rstat"><div class="rstat-val" style="font-size:.88rem;color:#7d4060">${name.substring(0,12)}</div><div class="rstat-lbl">Destination</div></div></div>`;
    toast(`Route found — ${km} km, ~${mins} min 💗`, "success");
  } catch(e) { console.error(e); }
}

/* ══════════════════════════════════
   FAKE CALL
══════════════════════════════════ */
function startFakeCall() {
  const av = {"Mom":"👩","Dad":"👨","Best Friend":"👫","Police":"👮"};
  $("callName").textContent   = S.callerName;
  $("callAvatar").textContent = av[S.callerName]||"👤";
  $("callStatus").textContent = "Incoming Call…";
  $("callTimer").textContent  = "";
  $("ansBtn").style.display   = "";
  $("callOverlay").style.display = "flex";
  document.body.style.overflow = "hidden";
  $("ringtone").play().catch(()=>{});
}

function answerCall() {
  $("ringtone").pause();
  $("callStatus").textContent = "Connected 💗";
  $("ansBtn").style.display   = "none";
  S.callSecs=0; clearInterval(S.callInterval);
  S.callInterval = setInterval(() => {
    S.callSecs++;
    const m=Math.floor(S.callSecs/60), s=String(S.callSecs%60).padStart(2,"0");
    $("callTimer").textContent = `${m}:${s}`;
  }, 1000);
}

function endCall() {
  const r=$("ringtone"); r.pause(); r.currentTime=0;
  clearInterval(S.callInterval);
  $("callOverlay").style.display = "none";
  document.body.style.overflow = "";
}

/* ══════════════════════════════════
   SETTINGS
══════════════════════════════════ */
function pickCaller(btn) {
  document.querySelectorAll(".chip").forEach(b=>b.classList.remove("active"));
  btn.classList.add("active"); S.callerName=btn.dataset.name;
  toast(`Caller set to ${S.callerName} 💗`, "info");
}

function setCustomCaller() {
  const n=$("customCaller").value.trim(); if(!n){toast("Enter a name","error");return;}
  S.callerName=n;
  document.querySelectorAll(".chip").forEach(b=>b.classList.remove("active"));
  toast(`Caller: "${n}" 💗`, "info");
}

/* ══════════════════════════════════
   POLICE / HELPLINE ALERT
══════════════════════════════════ */
function showPoliceAlert() {
  $("policeOverlay").style.display = "flex";
  document.body.style.overflow = "hidden";
}
function hidePoliceAlert() {
  $("policeOverlay").style.display = "none";
  document.body.style.overflow = "";
}

async function loadHistory() {
  const { ok, data } = await api("/api/sos/history");
  const el=$("historyList");
  if (!ok||!data.history?.length) { el.innerHTML=`<p style="font-size:.79rem;color:#b89aaa;font-weight:600">No SOS history yet.</p>`; return; }
  el.innerHTML = data.history.map(s=>`<div class="history-item"><strong>${s.trigger?.toUpperCase()}</strong> — ${new Date(s.activated_at).toLocaleString()} ${s.active?"🔴 Active":"✓"}</div>`).join("");
}