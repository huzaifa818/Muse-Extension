const status = document.querySelector("#status");
const checkButton = document.querySelector("#check");
const disconnectButton = document.querySelector("#disconnect");

async function call(type) {
  const result = await chrome.runtime.sendMessage({ type });
  if (result?.error) throw new Error(result.error);
  return result;
}
function show(text, good = false) {
  status.textContent = text;
  status.dataset.state = good ? "ok" : "info";
}
async function refreshStatus() {
  try {
    await call("musedesktop.connect").catch(() => {});
    const result = await call("musedesktop.status");
    if (result.connected) {
      show("Connected to MuseDesktop. Your existing Muse sign-in in Chrome will be used.", true);
    } else if (result.paired) {
      show("The extension is connected to this PC and is waiting for MuseDesktop to become available.");
    } else {
      show("Waiting for MuseDesktop. It will connect automatically when the desktop app is running.");
    }
  } catch (error) {
    show("Could not check the local connection: " + error.message);
  }
}
checkButton.addEventListener("click", async () => {
  checkButton.disabled = true;
  try { await refreshStatus(); }
  finally { checkButton.disabled = false; }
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
void refreshStatus();
