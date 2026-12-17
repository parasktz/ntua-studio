/* =====================================================================
   ΚΟΙΝΟΣ ΚΩΔΙΚΑΣ — φορτώνεται σε κάθε σελίδα μετά τα Firebase SDK
   και το config.js.
   ===================================================================== */

/* Ανθεκτικότητα ρυθμίσεων:
   • Δεκτό είτε FIREBASE_CONFIG (το δικό μας όνομα) είτε firebaseConfig
     (το όνομα του snippet της κονσόλας Firebase).
   • Αν λείπουν οι υπόλοιπες σταθερές (π.χ. επειδή αντικαταστάθηκε όλο
     το config.js), ισχύουν προεπιλογές. */
if (typeof ALLOWED_EMAIL_DOMAINS === "undefined") window.ALLOWED_EMAIL_DOMAINS = ["ntua.gr"];
if (typeof APP_URL === "undefined") window.APP_URL = "";
if (typeof MAX_HOURS_PER_DATE === "undefined") window.MAX_HOURS_PER_DATE = 4;
if (typeof LOCK_DAYS === "undefined") window.LOCK_DAYS = 1;

const CFG = (typeof FIREBASE_CONFIG !== "undefined" && FIREBASE_CONFIG)
  ? FIREBASE_CONFIG
  : (typeof firebaseConfig !== "undefined" && firebaseConfig ? firebaseConfig : null);

/* Εμφανής προειδοποίηση αν το config λείπει ή είναι placeholder */
if (!CFG || !CFG.apiKey || /^YOUR_/i.test(CFG.apiKey) || !/^AIza/.test(CFG.apiKey)) {
  document.addEventListener("DOMContentLoaded", () => {
    const d = document.createElement("div");
    d.className = "msg-err";
    d.style.cssText = "max-width:1100px;margin:14px auto 0;padding:12px 16px;";
    d.textContent = !CFG
      ? "Ρύθμιση: δεν βρέθηκε FIREBASE_CONFIG στο assets/config.js. Μην επικολλάτε το snippet της κονσόλας με τις γραμμές import — αντιγράψτε ΜΟΝΟ τις τιμές (apiKey κ.λπ.) μέσα στο έτοιμο FIREBASE_CONFIG του αρχείου."
      : "Ρύθμιση: το FIREBASE_CONFIG στο assets/config.js δεν έχει έγκυρο apiKey (πρέπει να ξεκινά από «AIza»). Κονσόλα Firebase → Project settings (⚙) → General → Your apps → Config.";
    const header = document.querySelector("header");
    if (header && header.nextSibling) document.body.insertBefore(d, header.nextSibling);
    else document.body.prepend(d);
  });
}
firebase.initializeApp(CFG || {});
const auth = firebase.auth();
const db = firebase.database();
/* ---------- Βοηθητικά ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const pad = n => String(n).padStart(2, "0");
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; };
const fmtDate = ds => { const [y,m,d] = ds.split("-"); return `${d}/${m}/${y}`; };
const dayName = ds => ["Κυρ","Δευ","Τρί","Τετ","Πέμ","Παρ","Σάβ"][new Date(ds+"T12:00:00").getDay()];
const fmtHour = h => `${pad(h)}:00–${pad(h+1)}:00`;
const normEmail = e => String(e || "").trim().toLowerCase();
/* Έλεγχος ιδρυματικού email: το domain πρέπει να είναι ένα από τα
   ALLOWED_EMAIL_DOMAINS ή subdomain τους (π.χ. mail.ntua.gr) */
function isAllowedEmail(email) {
  if (!Array.isArray(ALLOWED_EMAIL_DOMAINS) || !ALLOWED_EMAIL_DOMAINS.length) return true;
  const d = normEmail(email).split("@")[1] || "";
  return ALLOWED_EMAIL_DOMAINS.some(dom => d === dom.toLowerCase() || d.endsWith("." + dom.toLowerCase()));
}
const daysDiff = ds => Math.round((new Date(ds+"T00:00:00") - new Date(todayStr()+"T00:00:00")) / 86400000);

function toast(msg, err) {
  const t = $("toast");
  if (!t) return;
  t.textContent = msg;
  t.className = err ? "err show" : "show";
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove("show"), 3800);
}

/* ---------- Κατάσταση & realtime φόρτωση δεδομένων ---------- */
const S = {
  sessionId: null,
  session: null,        // { title, dateFrom, dateTo, hourStart, hourEnd }
  blocked: {},          // { "2026-10-01": { "9": true } }
  requests: {},         // { rid: { name, email, dept, notes, status, ... } }
  bookings: {},         // { "2026-10-01": { "9": { email, name, desc } } }
  weekIndex: 0,
  weekAnchored: false,  // το ημερολόγιο «κουμπώνει» μία φορά στην τρέχουσα εβδομάδα
  _ls: []
};
let _onData = () => {};
function watchData(cb) { if (cb) { _onData = cb; cb(); } }

function _detach() { S._ls.forEach(({ ref, cb }) => ref.off("value", cb)); S._ls = []; }
function _listen(ref, cb) { ref.on("value", cb); S._ls.push({ ref, cb }); }
function _fire() {
  const t = $("topSessionTitle");
  if (t) t.textContent = S.session ? S.session.title : "";
  _onData();
}

/* ΑΣΦΑΛΕΙΑ: μόνο το activeSession και το meta (τίτλος/ημερομηνίες) είναι
   δημόσια. Τα ευαίσθητα (requests, bookings, blocked) διαβάζονται ΜΟΝΟ
   από συνδεδεμένο χρήστη — γι' αυτό οι αντίστοιχοι listeners μπαίνουν
   μόνο όταν υπάρχει auth.currentUser. Έτσι οι ανώνυμες σελίδες (αρχική,
   αίτηση) δεν ζητούν ποτέ δεδομένα που δεν επιτρέπεται να δουν. */
let _activeSid = null;
function _loadSid(sid) {
  _detach();
  S.sessionId = sid;
  S.session = null; S.blocked = {}; S.requests = {}; S.bookings = {}; S.reqReady = false;
  S.weekAnchored = false;   // νέο/άλλο session → ξανά «κούμπωμα» στο σήμερα
  if (!sid) { _fire(); return; }
  const base = db.ref("sessions/" + sid);
  _listen(base.child("meta"), s => { S.session = s.val(); _fire(); });   // δημόσιο
  if (auth.currentUser) {                                                 // μόνο συνδεδεμένοι
    _listen(base.child("blocked"),  s => { S.blocked  = s.val() || {}; _fire(); });
    _listen(base.child("requests"), s => { S.requests = s.val() || {}; S.reqReady = true; _fire(); });
    _listen(base.child("bookings"), s => { S.bookings = s.val() || {}; _fire(); });
  } else {
    S.reqReady = true;  // ανώνυμη σελίδα: δεν περιμένουμε requests
  }
  _fire();
}

db.ref("activeSession").on("value", snap => { _activeSid = snap.val(); _loadSid(_activeSid); });
/* Μετά τη σύνδεση/αποσύνδεση ξαναφορτώνουμε ώστε να (απο)δεσμευτούν τα ευαίσθητα */
auth.onAuthStateChanged(() => { _loadSid(_activeSid); });

/* ---------- Παράγωγα δεδομένα ---------- */
function datesOf(session) {
  if (!session) return [];
  const out = [];
  let d = new Date(session.dateFrom + "T12:00:00");
  const end = new Date(session.dateTo + "T12:00:00");
  while (d <= end && out.length < 400) {
    out.push(`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}
function hoursOf(session) {
  if (!session) return [];
  const out = [];
  for (let h = session.hourStart; h < session.hourEnd; h++) out.push(h);
  return out;
}
function sessionDates() { return datesOf(S.session); }
function sessionHours() { return hoursOf(S.session); }
function approvedUsers() {
  return Object.entries(S.requests)
    .filter(([, r]) => r.status === "approved")
    .map(([id, r]) => ({ id, ...r }));
}
function userSlots(email) {
  const out = [];
  for (const [date, hrs] of Object.entries(S.bookings || {}))
    for (const [h, b] of Object.entries(hrs || {}))
      if (normEmail(b.email) === normEmail(email)) out.push({ date, hour: +h, ...b });
  out.sort((a, b) => a.date === b.date ? a.hour - b.hour : a.date.localeCompare(b.date));
  return out;
}
function userHoursOn(email, date) {
  return Object.values(S.bookings?.[date] || {}).filter(b => normEmail(b.email) === normEmail(email)).length;
}
/* Ο χρήστης αλλάζει slot μόνο έως LOCK_DAYS ημέρα(-ες) πριν την ημερομηνία */
const userCanEditDate = date => daysDiff(date) >= LOCK_DAYS;

/* ---------- Modal (στις σελίδες που έχουν #overlay) ---------- */
function openModal({ title, meta, bodyHTML, buttons }) {
  if (!$("overlay")) return;
  $("mTitle").textContent = title || "";
  $("mMeta").textContent = meta || "";
  $("mBody").innerHTML = bodyHTML || "";
  const bt = $("mBtns");
  bt.innerHTML = "";
  (buttons || []).forEach(b => {
    const el = document.createElement("button");
    el.className = "btn " + (b.kind || "secondary");
    el.textContent = b.label;
    el.onclick = () => { const r = b.onClick ? b.onClick() : null; if (r !== false) closeModal(); };
    bt.appendChild(el);
  });
  $("overlay").classList.add("open");
}
const closeModal = () => { const o = $("overlay"); if (o) o.classList.remove("open"); };

document.addEventListener("DOMContentLoaded", () => {
  const ov = $("overlay");
  if (ov) {
    ov.addEventListener("click", e => { if (e.target === ov) closeModal(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });
  }
  const lo = $("btnLogout");
  if (lo) lo.addEventListener("click", async () => { await auth.signOut(); location.href = "index.html"; });
});

/* =====================================================================
   ΗΜΕΡΟΛΟΓΙΟ — κοινός renderer (εβδομάδα-εβδομάδα)
   who: "admin" | "user" · myEmail: email συνδεδεμένου χρήστη (για "user")
   data (προαιρετικό): { session, bookings, blocked, sid, readOnly } για
   προβολή ΟΠΟΙΟΥΔΗΠΟΤΕ session (π.χ. παλιού). Χωρίς data → ενεργό session (S).
   ===================================================================== */
const _calState = {};   // weekIndex/anchor ανά container
function buildCalendar(containerId, who, myEmail, onCellClick, data) {
  const box = $(containerId);
  if (!box) return;
  const session  = data ? data.session  : S.session;
  const bookings = (data ? data.bookings : S.bookings) || {};
  const blocked  = (data ? data.blocked  : S.blocked)  || {};
  const sid      = data ? data.sid       : S.sessionId;
  const readOnly = data ? !!data.readOnly : false;
  if (!session) { box.innerHTML = '<p class="empty">Δεν έχει οριστεί session.</p>'; return; }
  const dates = datesOf(session), hours = hoursOf(session);
  if (!dates.length || !hours.length) { box.innerHTML = '<p class="empty">Μη έγκυρο χρονικό παράθυρο.</p>'; return; }

  /* Κατάσταση εβδομάδας ανά container· «κούμπωμα» στο σήμερα την πρώτη φορά
     ή όταν αλλάζει το session που προβάλλεται. */
  const st = _calState[containerId] || (_calState[containerId] = { sid: undefined, weekIndex: 0, anchored: false });
  if (st.sid !== sid) { st.sid = sid; st.anchored = false; st.weekIndex = 0; }
  if (!st.anchored) {
    let idx = dates.indexOf(todayStr());
    if (idx < 0) idx = daysDiff(dates[0]) > 0 ? 0 : dates.length - 1;
    st.weekIndex = Math.floor(idx / 7);
    st.anchored = true;
  }
  const weeks = Math.ceil(dates.length / 7);
  st.weekIndex = Math.min(Math.max(st.weekIndex, 0), weeks - 1);
  const wi = st.weekIndex;
  const wDates = dates.slice(wi * 7, wi * 7 + 7);

  let html = `
    <div class="cal-head">
      <div class="cal-range">${fmtDate(wDates[0])} – ${fmtDate(wDates[wDates.length-1])}
        <span class="hint" style="font-weight:400"> · εβδομάδα ${wi+1}/${weeks}</span></div>
      <div class="cal-nav">
        <button class="btn secondary small" data-nav="-1" ${wi===0?"disabled":""}>← Προηγούμενη</button>
        <button class="btn secondary small" data-nav="today">Σήμερα</button>
        <button class="btn secondary small" data-nav="1" ${wi===weeks-1?"disabled":""}>Επόμενη →</button>
      </div>
    </div>
    <div class="cal-scroll"><table class="cal"><thead><tr><th></th>`;
  wDates.forEach(d => html += `<th>${dayName(d)}<span class="d">${fmtDate(d)}</span></th>`);
  html += `</tr></thead><tbody>`;

  hours.forEach(h => {
    html += `<tr><td class="hour">${fmtHour(h)}</td>`;
    wDates.forEach(date => {
      const b = bookings?.[date]?.[h];
      const isBlocked = !!blocked?.[date]?.[h];
      const past = daysDiff(date) < 0;
      let cls = "slot", tag = "", title = "";
      if (isBlocked) { cls += " blocked"; title = "Μη διαθέσιμο (κλειστό studio)"; }
      else if (b) {
        const mine = who === "user" && normEmail(b.email) === normEmail(myEmail);
        if (who === "admin" || mine) {
          cls += " mine";
          tag = esc(who === "admin" ? (b.name || b.email) : (b.desc || "Κράτησή μου"));
          title = `${b.name || b.email} — ${b.desc || ""}`;
        } else { cls += " other"; tag = "Δεσμευμένο"; title = "Δεσμευμένο από άλλον χρήστη"; }
      }
      if (past) cls += " past";
      else if (who === "user" && !userCanEditDate(date)) cls += " locked";
      html += `<td class="${cls}" data-date="${date}" data-hour="${h}" title="${esc(title)}">${tag?`<span class="tag">${tag}</span>`:""}</td>`;
    });
    html += `</tr>`;
  });
  html += `</tbody></table></div>
    <div class="legend">
      <span><i class="l-free"></i>Διαθέσιμο</span>
      <span><i class="l-mine"></i>${who==="admin"?"Κράτηση χρήστη":"Δική μου κράτηση"}</span>
      ${who==="user"?'<span><i class="l-other"></i>Δεσμευμένο από άλλον</span>':""}
      <span><i class="l-blocked"></i>Μη διαθέσιμο studio</span>
      <span><i class="l-locked"></i>Κλειδωμένο (παρελθόν / &lt;${LOCK_DAYS} ημέρα)</span>
    </div>`;
  box.innerHTML = html;

  box.querySelectorAll("[data-nav]").forEach(btn => btn.onclick = () => {
    if (btn.dataset.nav === "today") {
      let idx = dates.indexOf(todayStr());
      if (idx < 0) idx = daysDiff(dates[0]) > 0 ? 0 : dates.length - 1;
      st.weekIndex = Math.floor(idx / 7);
    } else {
      st.weekIndex += +btn.dataset.nav;
    }
    buildCalendar(containerId, who, myEmail, onCellClick, data);
  });
  if (onCellClick && !readOnly) {
    box.querySelectorAll("td.slot").forEach(td =>
      td.addEventListener("click", () => onCellClick(td.dataset.date, +td.dataset.hour)));
  }
}

/* =====================================================================
   ΛΟΓΑΡΙΑΣΜΟΙ & EMAIL — όλα μέσω Firebase, χωρίς τρίτες υπηρεσίες.
   • Με την ΥΠΟΒΟΛΗ αίτησης δημιουργείται λογαριασμός με κρυπτογραφικά
     τυχαίο μυστικό (που δεν το γνωρίζει κανείς) και ΤΟ ΙΔΙΟ το Firebase
     στέλνει αυτόματα email «Ορισμός κωδικού»: ο χρήστης ορίζει τον
     προσωπικό του κωδικό, ο οποίος δεν λήγει ποτέ.
   • Κανένας κωδικός δεν ταξιδεύει ποτέ μέσα σε email και ούτε κωδικός
     ούτε email εμφανίζονται σε URL — ο σύνδεσμος του Firebase περιέχει
     μόνο ένα μίας χρήσης, χρονικά περιορισμένο token ενέργειας.
   • Ειδοποιήσεις με ελεύθερο κείμενο (έγκριση, αλλαγές από τον admin)
     ανοίγουν ως έτοιμα email στο πρόγραμμα αλληλογραφίας του
     διαχειριστή, για αποστολή με ένα κλικ.
   ===================================================================== */
function baseURL() {
  let b = APP_URL || location.href.replace(/[?#].*$/, "").replace(/[^\/]*$/, "");
  if (!b.endsWith("/")) b += "/";
  return b;
}
/* Ο σύνδεσμος ΔΕΝ περιέχει ποτέ email ή κωδικό — μόνο τη σελίδα εισόδου */
const scheduleLink = () => baseURL() + "schedule.html";

/* Κρυπτογραφικά τυχαίο αρχικό μυστικό λογαριασμού (24 χαρακτήρες).
   ΔΕΝ αποστέλλεται και ΔΕΝ αποθηκεύεται πουθενά σε αναγνώσιμη μορφή —
   ο χρήστης ορίζει δικό του κωδικό μέσω του email του Firebase. */
function randomSecret(len = 24) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const a = new Uint32Array(len);
  crypto.getRandomValues(a);
  let p = "";
  for (let i = 0; i < len; i++) p += chars[a[i] % chars.length];
  return p;
}

/* Δεύτερη σύνδεση Firebase, ώστε η δημιουργία λογαριασμού να μην
   επηρεάζει τον συνδεδεμένο χρήστη/διαχειριστή της σελίδας */
let _secApp = null;
function secondaryAuth() {
  if (!_secApp) _secApp = firebase.initializeApp(FIREBASE_CONFIG, "acctCreate");
  return _secApp.auth();
}

/* Δημιουργία λογαριασμού (αν δεν υπάρχει) + email «Ορισμός κωδικού»
   που στέλνει ΤΟ ΙΔΙΟ το Firebase. Επιστρέφει:
   "created" | "exists" | "error" */
async function provisionAccount(email) {
  email = normEmail(email);
  try {
    await secondaryAuth().createUserWithEmailAndPassword(email, randomSecret());
    await secondaryAuth().signOut();
    try { await auth.sendPasswordResetEmail(email); } catch (e) {}
    return "created";
  } catch (e) {
    if (e.code === "auth/email-already-in-use") return "exists";
    console.error("provisionAccount:", e);
    return "error";
  }
}

/* Αναλυτικό ελληνικό μήνυμα για σφάλματα σύνδεσης του Firebase */
function authErrorMessage(e) {
  const c = (e && e.code) || "";
  const msg = {
    "auth/user-not-found": "Δεν υπάρχει λογαριασμός με αυτό το email.",
    "auth/wrong-password": "Λανθασμένος κωδικός (ή δεν έχει οριστεί ακόμη κωδικός).",
    "auth/invalid-credential": "Λανθασμένο email ή κωδικός (ή δεν έχει οριστεί ακόμη κωδικός).",
    "auth/invalid-login-credentials": "Λανθασμένο email ή κωδικός (ή δεν έχει οριστεί ακόμη κωδικός).",
    "auth/invalid-email": "Μη έγκυρη μορφή email.",
    "auth/too-many-requests": "Πολλές αποτυχημένες προσπάθειες — το Firebase μπλόκαρε προσωρινά τις συνδέσεις από αυτή τη συσκευή. Περιμένετε λίγο ή κάντε επαναφορά κωδικού.",
    "auth/operation-not-allowed": "Η σύνδεση Email/Password δεν είναι ενεργοποιημένη στο Firebase (κονσόλα → Authentication → Sign-in method).",
    "auth/network-request-failed": "Πρόβλημα δικτύου — ελέγξτε τη σύνδεσή σας.",
    "auth/user-disabled": "Ο λογαριασμός έχει απενεργοποιηθεί από τον διαχειριστή."
  }[c] || "Αποτυχία σύνδεσης.";
  return c ? `${msg} [${c}]` : msg;
}

/* Ανοίγει έτοιμο email στο προεπιλεγμένο πρόγραμμα αλληλογραφίας */
function openMailDraft(to, subject, message) {
  const a = document.createElement("a");
  a.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const slotsText = email => {
  const s = userSlots(email);
  return s.length ? s.map(x => `• ${dayName(x.date)} ${fmtDate(x.date)}  ${fmtHour(x.hour)}  — ${x.desc || ""}`).join("\n")
                  : "— καμία κράτηση —";
};

/* Αλλαγές σε slots από τον ADMIN → έτοιμο email ενημέρωσης προς τον
   χρήστη με τον πλήρη νέο προγραμματισμό του. Διαδοχικές αλλαγές του
   ίδιου χρήστη ομαδοποιούνται σε ένα email. (Οι αλλαγές που κάνει ο
   ίδιος ο χρήστης εμφανίζονται ζωντανά στη σελίδα του.) */
const _pendingMail = {};
function queueChangeEmail(email) {
  email = normEmail(email);
  clearTimeout(_pendingMail[email]);
  _pendingMail[email] = setTimeout(() => { delete _pendingMail[email]; openChangeEmail(email); }, 2500);
}
function openChangeEmail(email) {
  const u = approvedUsers().find(x => normEmail(x.email) === email);
  const name = u ? u.name : email;
  const subject = `Ενημέρωση κρατήσεων βιντεοσκόπησης — ${S.session ? S.session.title : ""}`;
  const body = `Αγαπητέ/ή ${name},\n\nΟι κρατήσεις σας στο studio ενημερώθηκαν από τον διαχειριστή. Τρέχων προγραμματισμός:\n\n${slotsText(email)}\n\nΠροβολή/αλλαγές: ${scheduleLink()}`;
  openMailDraft(email, subject, body);
  toast(`Άνοιξε email ενημέρωσης προς ${email} — πατήστε αποστολή.`);
}
