const form = document.querySelector("#pair-form");
const code = document.querySelector("#code");
const status = document.querySelector("#status");
const pairButton = document.querySelector("#pair");
const checkButton = document.querySelector("#check");
const disconnectButton = document.querySelector("#disconnect");

async function call(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...extra });
  if (result?.error) throw new Error(result.error);
  return result;
}
function show(text, good = false) {
  status.textContent = text;
  status.dataset.state = good ? "ok" : "info";
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  pairButton.disabled = true;
  show("Connecting to MuseDesktop…");
  try {
    await call("musedesktop.pair", { code: code.value });
    code.value = "";
    show("Connected. Keep MuseDesktop running; requests will use this Muse extension.", true);
  } catch (error) {
    show(error.message);
  } finally {
    pairButton.disabled = false;
  }
});
checkButton.addEventListener("click", async () => {
  checkButton.disabled = true;
  try {
    const result = await call("musedesktop.status");
    show(result.connected ? "Connected to MuseDesktop." :
      result.paired ? "Paired, but MuseDesktop is not currently reachable." :
      "Not paired. Generate a code in MuseDesktop.", result.connected);
  } catch (error) {
    show(error.message);
  } finally {
    checkButton.disabled = false;
  }
});
disconnectButton.addEventListener("click", async () => {
  disconnectButton.disabled = true;
  try {
    await call("musedesktop.disconnect");
    show("Disconnected from MuseDesktop.");
  } catch (error) {
    show(error.message);
  } finally {
    disconnectButton.disabled = false;
  }
});
