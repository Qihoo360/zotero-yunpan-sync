// Kept only for profiles that still have the old dialog cached. New versions
// render the flow in the registered Zotero preference pane instead.
var ZoteroYunpanSyncPreferences = {
  login: function () {
    if (Zotero.YunpanSync && Zotero.YunpanSync.openPreferences) {
      Zotero.YunpanSync.openPreferences();
    }
  },
};
