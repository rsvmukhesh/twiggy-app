const el = id => document.getElementById(id);
const setup = el("setup"), feed = el("feed"), chat = el("chat");
let token = sessionStorage.getItem("twiggy"), busy = false, profile;
let toastTimer, recent = [];
function node(parent, tag, text, cls = "") {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  parent.append(n);
  return n;
}
function toast(message) {
  const box = el("notice");
  (document.querySelector("dialog[open]") || document.body).append(box);
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidden = true, 4000);
}
function action(fn) {
  return async e => {
    e?.preventDefault();
    try { await fn(e); } catch (err) { toast(err.message); }
  };
}
async function api(path, method = "GET", body, key = token) {
  const headers = {};
  if (key) headers.Authorization = "Bearer " + key;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch("/api/" + path, { method, headers, body: JSON.stringify(body) });
  if (res.status === 204) return;
  const data = await res.json();
  if (["auth/signup","auth/login"].includes(path) && res.status === 400 && Array.isArray(data.fields)) {
    const fields = data.fields.map(path => path[0]);
    if (fields.some(field => ["diet", "city", "allergens", "address"].includes(field)))
      throw Error("This server still uses the old signup form. Restart the updated Twiggy API and refresh this page.");
    const messages = {
      name: "Enter your name (up to 100 characters).",
      phone: "Enter a phone number with 10–15 digits.",
      email: "Enter a valid email address.",
      password: "Use a password with 12–256 characters."
    };
    throw Error(messages[fields[0]] || "Refresh the page to load the current signup form.");
  }
  if (res.status === 401 && key && key === token) leave();
  if (!res.ok) throw Object.assign(Error(data.error), { status:res.status });
  return data;
}
function openPanel(id) {
  document.querySelector("dialog[open]")?.close();
  el("notice").hidden = true;
  el(id).showModal();
}
for (const b of document.querySelectorAll(".close")) b.onclick = () => b.closest("dialog").close();
function prefs() {
  const f = new FormData(setup);
  const destination = f.has("address") ? { address:f.get("address") } : { city:f.get("city") };
  return { ...destination, diet:f.get("diet"), budget:Number(f.get("budget")), allergens:f.getAll("allergens") };
}
for (const value of ["peanut","tree_nut","dairy","egg","soy","gluten","shellfish"]) {
  const label = node(setup.querySelector("fieldset"), "label", value.replace("_"," "));
  const box = document.createElement("input");
  Object.assign(box, { type:"checkbox", name:"allergens", value });
  label.prepend(box);
}
function fillProfile() {
  if (!profile) return;
  for (const k of ["city","diet","budget"]) setup.elements[k].value = profile[k] ?? "";
  setup.elements.address.value = profile.address?.line1 || "";
  for (const box of setup.querySelectorAll("input[type=checkbox]")) box.checked = !!profile.allergens?.includes(box.value);
  el("address").textContent = profile.setupPending ? "Include Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. ETA uses the city centre."
    : "Delivery city · " + profile.city;
  if (profile.setupPending) return;
  el("city").textContent = profile.city + " ▾";
  el("preferences").textContent = setup.elements.diet.selectedOptions[0].text + " · ₹" + profile.budget + " ▾";
}
function leave() {
  sessionStorage.removeItem("twiggy");
  token = undefined;
  location.reload();
}
function accountMode(mode, email) {
  const signed = mode === "profile", create = mode === "signup";
  el("accountTitle").textContent = signed ? "Your profile" : "Welcome to Genie";
  el("identity").textContent = signed ? email || "Demo account" : "Sign in to see your saved preferences and orders.";
  el("profile").querySelector(".close").hidden = !signed;
  el("authModes").hidden = el("login").hidden = el("demo").hidden = el("connect").hidden = signed;
  el("signupMode").disabled = create;
  el("signinMode").disabled = !create;
  el("logout").hidden = el("copy").hidden = setup.querySelector("button").hidden = !signed;
  el("logoutAll").hidden = !signed || !email;
  setup.hidden = !signed;
  el("demoCity").hidden = setup.elements.city.disabled = !!email;
  el("delivery").hidden = setup.elements.address.disabled = !email;
  setup.elements.address.required = !!email;
  el("registration").hidden = !create;
  for (const input of el("registration").querySelectorAll("input")) {
    input.disabled = !create;
    input.required = create;
  }
  el("login").elements.password.autocomplete = create ? "new-password" : "current-password";
  el("submitAuth").textContent = create ? "Create account" : "Sign in";
}
el("profile").oncancel = e => { if (!token || profile?.setupPending) e.preventDefault(); };
el("signinMode").onclick = () => accountMode("signin");
el("signupMode").onclick = () => accountMode("signup");
el("demo").onclick = action(async () => {
  await enter((await api("eval/token","POST",{ city:"Bengaluru", diet:"veg", budget:500, allergens:[] })).token);
});
async function enter(key) {
  const [p, session] = await Promise.all(["profile","auth/session"].map(path => api(path,"GET",undefined,key)));
  accountMode("profile", session.email);
  if (session.name) el("identity").textContent = [session.name, session.phone, session.email].join(" · ");
  el("connect").closest("details").hidden = !!p.setupPending;
  token = key;
  profile = p;
  sessionStorage.setItem("twiggy", key);
  fillProfile();
  feed.querySelectorAll(".user,.reply,details").forEach(n => n.remove());
  feed.firstElementChild.hidden = false;
  el("profile").close();
  el("login").reset();
  el("connect").reset();
  if (p.setupPending) {
    el("accountTitle").textContent = "Set up your first delivery";
    el("profile").querySelector(".close").hidden = true;
    setup.querySelector("button").textContent = "Save and start chatting";
    openPanel("profile");
    return;
  }
  setup.querySelector("button").textContent = "Save preferences";
  recent = [];
  el("assistant").hidden = false;
  await Promise.all([refresh(), loadOrders()]);
  watchDelivery();
  chat.elements[0].focus();
}
el("account").onclick = el("city").onclick = el("preferences").onclick = () => {
  if (busy) return toast("Please wait for the current change.");
  fillProfile();
  openPanel("profile");
};
setup.onsubmit = action(async () => {
  if (!token) return el("login").requestSubmit();
  await api("profile","PUT",prefs());
  await enter(token);
});
el("login").onsubmit = action(async e => {
  const f = new FormData(e.target);
  const login = { email:f.get("email"),password:f.get("password") };
  const create = !el("registration").hidden;
  if (create) {
    if (!f.get("name").trim()) throw Error("Enter your name.");
    if (!/^\+?\d{10,15}$/.test(f.get("phone").replace(/[ ()-]/g,""))) throw Error("Enter a phone number with 10–15 digits.");
    Object.assign(login, { name:f.get("name"), phone:f.get("phone") });
  }
  await enter((await api(create ? "auth/signup" : "auth/login","POST",login)).token);
});
el("connect").onsubmit = action(() => enter(el("connect").elements.token.value.trim()));
el("endpoint").textContent = location.origin + "/mcp";
el("copy").onclick = action(async () => {
  if (!token) throw Error("Sign in first.");
  await navigator.clipboard.writeText(token);
  toast("Token copied. Keep it private.");
});
el("logout").onclick = el("logoutAll").onclick = action(async e => {
  const all = e.currentTarget.id === "logoutAll";
  if (all && !confirm("Sign out on all devices, including connected MCP clients?")) return;
  await api(all ? "auth/logout-all" : "auth/logout","POST");
  leave();
});
function render(cart) {
  const lines = el("chatItems");
  lines.replaceChildren();
  if (!cart.items.length) node(lines,"p","Your cart is empty.");
  for (const item of cart.items) {
    const row = node(lines,"div","","row");
    node(row,"span",item.quantity + " × " + item.name);
    node(row,"b","₹" + item.subtotal);
  }
  el("chatTotal").textContent = "₹" + cart.total;
  const over = cart.remainingBudget < 0;
  el("chatBudget").classList.toggle("overBudget", over);
  el("chatBudget").textContent = over ? "₹" + Math.abs(cart.remainingBudget) + " over budget. Reduce the cart to continue."
    : "₹" + cart.remainingBudget + " left in your budget";
  el("chatPreview").hidden = over || !cart.items.length;
  el("clearCart").hidden = !cart.items.length;
}
async function refresh() {
  const key = token;
  const data = await api("cart");
  if (key === token && !busy) render(data);
}
const statusLabels = { PLACED:"Order placed", ACCEPTED:"Accepted", PREPARING:"Preparing", OUT_FOR_DELIVERY:"Out for delivery", DELIVERED:"Delivered", CANCELLED:"Cancelled" };
const active = o => !["DELIVERED","CANCELLED"].includes(o.status);
async function loadOrders() {
  const key = token;
  const data = await api("orders");
  if (key !== token) return;
  recent = data;
}
window.addEventListener("focus", () => {
  if (!token || busy || profile?.setupPending) return;
  Promise.all([refresh(),loadOrders()]).then(watchDelivery).catch(()=>{});
});
async function init() {
  if (token) return enter(token);
  accountMode("signin");
  openPanel("profile");
}
let reconnectTimer;
const recovery = el("recovery");
recovery.oncancel = e => e.preventDefault();
async function restoreSession() {
  clearTimeout(reconnectTimer);
  const retry = el("retryConnection");
  if (retry.disabled) return;
  retry.disabled = true;
  try {
    await init();
    recovery.close();
  } catch (err) {
    if (!token) return;
    if (err.status !== 503 && !(err instanceof TypeError)) {
      recovery.close();
      toast(err.message);
      return;
    }
    el("connectionStatus").textContent = "We can’t load your account right now. We’ll try again in 15 seconds. Your session is saved in this tab.";
    if (!recovery.open) recovery.showModal();
    reconnectTimer = setTimeout(restoreSession, 15000);
  } finally { retry.disabled = false; }
}
el("retryConnection").onclick = restoreSession;
