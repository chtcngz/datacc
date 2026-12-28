JsonView.settings.t = s => __(s);
natsWorkspace($(".ns-workbench"));

// A stream or bucket found in the search of the page around this one. It waits for the operation in hand.
let wantedStream = "", listedFor = "";
function openWanted() {
  const model = $(".ns-workbench").model;
  if (!wantedStream || !model?.choose || model.busy) return;
  const name = wantedStream;
  // A new one is not in the list yet, which also tells where its newest messages are.
  if (!model.about[name] && listedFor !== name) {
    listedFor = name;
    model.open("streams");
    return;
  }
  wantedStream = listedFor = "";
  model.choose(name);
}
$(".ns-workbench").addEventListener("ns-idle", () => setTimeout(openWanted));
window.addEventListener("message", e => {
  if (e.source !== parent || e.origin !== location.origin || e.data?.type !== "nats-open" || typeof e.data.name !== "string") return;
  wantedStream = e.data.name;
  openWanted();
});
