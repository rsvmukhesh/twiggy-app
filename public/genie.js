function displayOptions(reply, event) {
  reply.replaceChildren();
  reply.classList.add("suggestions");
  node(reply,"strong",event.alternative ? "No exact match. Try one of these instead." : "Here’s what I found");
  event.options.forEach((option,i) => {
    const row = node(reply,"div","","option");
    const info = node(row,"div","");
    node(info,"b",option.quantity + " × " + option.name);
    node(info,"small",option.restaurant + " · " + option.eta + " min");
    const add = node(row,"button","Add · ₹" + option.total);
    add.setAttribute("aria-label","Add option " + (i+1) + ", " + option.name + " for ₹" + option.total);
    add.onclick = () => send("Add option " + (i+1));
  });
}
let followLatest = true;
feed.addEventListener("scroll", () => {
  followLatest = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 24;
});
new ResizeObserver(() => {
  if (followLatest) feed.scrollTop = feed.scrollHeight;
}).observe(feed);
window.addEventListener("resize", () => {
  if (followLatest) feed.scrollTop = feed.scrollHeight;
});
async function send(message) {
  if (!token || busy || !message.trim()) return;
  busy = true;
  followLatest = true;
  feed.querySelectorAll(".reply button").forEach(button => button.remove());
  feed.setAttribute("aria-busy","true");
  el("chatPreview").disabled = el("account").disabled = chat.elements[1].disabled = true;
  feed.firstElementChild.hidden = true;
  node(feed,"div",message,"user");
  const trace = node(feed,"details","");
  const summary = node(trace,"summary","Checking…");
  const reply = node(feed,"div","","reply");
  feed.scrollTop = feed.scrollHeight;
  chat.elements[0].value = "";
  const calls = [];
  let previewFailed = false, options, done = false;
  try {
    const res = await fetch("/api/genie", { method:"POST", headers: {
      Authorization:"Bearer " + token, "Content-Type":"application/json" }, body:JSON.stringify({ message }) });
    if (res.status === 401) return leave();
    if (res.status === 503) {
      reply.textContent = "Twiggy can't reach the database. Try again shortly.";
      return;
    }
    if (!res.ok) throw Error();
    let buffer = "";
    for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += part;
      const rows = buffer.split("\n");
      buffer = rows.pop();
      for (const row of rows) {
        const event = JSON.parse(row);
        if (event.options) options = event;
        if (event.done) done = true;
        if (event.previewFailed) previewFailed = true;
        if (event.cart) render(event.cart);
        if (event.tool) {
          calls.push(event.tool);
          const label = toolLabels[event.tool] || event.tool.replaceAll("_"," ");
          summary.textContent = calls.length + (calls.length === 1 ? " call · " : " calls · ") + label;
          const step = node(trace,"div",calls.length + ". " + label);
          node(step,"code"," · " + event.tool + (Object.keys(event.args).length ? " " + JSON.stringify(event.args) : ""));
        }
        if (event.delta) reply.textContent += event.delta;
      }
      if (followLatest) feed.scrollTop = feed.scrollHeight;
    }
    if (!done || buffer) throw Error("Incomplete reply");
    if (options) displayOptions(reply, options);
    if (previewFailed) {
      const retry = node(reply, "button", "Retry preview");
      retry.onclick = () => { if (!busy) { retry.remove(); send("preview"); } };
      feed.scrollTop = feed.scrollHeight;
    }
  } catch {
    reply.textContent = "Reply interrupted. Check your cart or track your order before trying again.";
    await api("cart").then(render).catch(()=>{});
  }
  finally {
    if (!calls.length) trace.remove();
    if (calls.includes("place_order") || calls.includes("cancel_order") || calls.includes("track_order")) {
      await loadOrders().catch(() => {});
      watchDelivery();
    }
    busy = false;
    el("chatPreview").disabled = el("account").disabled = chat.elements[1].disabled = false;
    feed.setAttribute("aria-busy","false");
    if (followLatest) feed.scrollTop = feed.scrollHeight;
    chat.elements[0].focus({preventScroll:true});
  }
}
const toolLabels = {
  view_cart:"Check cart", search_restaurants:"Find matching restaurants", get_menu:"Check menu",
  add_to_cart:"Update cart", preview_order:"Review total and delivery", place_order:"Submit approval",
  track_order:"Check delivery status", cancel_order:"Request cancellation"
};
el("chatPreview").onclick = () => send("preview");
el("clearCart").onclick = () => { if (!busy) send("Clear my cart"); };
chat.onsubmit = e => { e.preventDefault(); send(chat.elements[0].value); };
document.querySelectorAll(".chips button").forEach(b => b.onclick = () => send(b.textContent));

let deliveryStream;
async function watchDelivery() {
  deliveryStream?.abort();
  const panel = el("deliveryUpdates");
  const order = recent.find(active) || recent[0];
  panel.hidden = !order;
  if (!order) return;
  const controller = deliveryStream = new AbortController();
  const {signal} = controller;
  const key = token;
  panel.textContent = order.restaurant.name + " · " + statusLabels[order.status];
  if (!active(order)) return;
  let backoff = 1500;
  while (!signal.aborted && key === token) {
    try {
      const response = await fetch("/api/orders/" + encodeURIComponent(order.id) + "/events", {
        headers:{ Authorization:"Bearer " + key, Accept:"text/event-stream" }, signal
      });
      if (signal.aborted || key !== token) return;
      if (response.status === 401) return leave();
      if ([403,404].includes(response.status)) { panel.hidden = true; return; }
      if (!response.ok) throw Error();
      let buffer = "";
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        if (signal.aborted || key !== token) return;
        const frames = (buffer + chunk).split("\n\n");
        buffer = frames.pop();
        for (const frame of frames) {
          const line = frame.split("\n").find(l => l.startsWith("data: "));
          if (!line) continue;
          const update = JSON.parse(line.slice(6));
          if (update.id !== order.id || !Object.hasOwn(statusLabels, update.status)) continue;
          backoff = 1500;
          order.status = update.status;
          panel.textContent = update.restaurant.name + " · " + statusLabels[update.status];
          if (!active(update)) { await loadOrders().catch(()=>{}); return; }
        }
      }
    } catch { if (signal.aborted) return; }
    if (signal.aborted || key !== token) return;
    panel.textContent = "Reconnecting to delivery updates…";
    await new Promise(resolve => setTimeout(resolve, backoff));
    backoff = Math.min(15000, backoff * 2);
  }
}
restoreSession();
