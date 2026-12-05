var EXPORTED_SYMBOLS = [];
var ZoteroYunpanSync;
var chromeHandle;

async function startup(data, reason) {
  await Zotero.initializationPromise;
  chromeHandle = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup)
    .registerChrome(Services.io.newURI(data.rootURI + 'manifest.json'), [
      ['content', 'zotero-yunpan-sync', 'content/']
    ]);
  // Zotero injects Services, Zotero, crypto and timers into this sandbox.
  // An empty subscript scope loses those globals.
  Services.scriptloader.loadSubScript(data.rootURI + 'content/plugin.js', globalThis);
  if (ZoteroYunpanSync.registerPreferences) {
    await ZoteroYunpanSync.registerPreferences(data.id);
  }
  for (var win of Zotero.getMainWindows()) {
    ZoteroYunpanSync.startup(win);
  }
}

function onMainWindowLoad({ window }) {
  if (ZoteroYunpanSync) ZoteroYunpanSync.startup(window);
}

function onMainWindowUnload({ window }) {
  if (ZoteroYunpanSync) ZoteroYunpanSync.removeWindow(window);
}

function shutdown(data, reason) {
  if (typeof ZoteroYunpanSync !== 'undefined') ZoteroYunpanSync.shutdown(data, reason);
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function install(data, reason) {}
function uninstall(data, reason) {}
