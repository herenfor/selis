/**
 * The single registry of UI message catalogs.
 *
 * Adding a panel:
 * 1. catalogs/<name>.ts — `defineMessages("<name>", { "<name>.key": "中文" })`;
 *    use `{ zh, note, max }` when a translator needs context or a length budget,
 *    and "<base>.one"/"<base>.other" pairs for count-dependent text.
 * 2. en/<name>.json and zh-TW/<name>.json — `{}`; translations arrive via
 *    `npm run i18n:import` (add `--locale zh-TW` for Traditional Chinese).
 * 3. Register all three below (imports + CATALOGS + zhCN + en + EN_FILES +
 *    zhTW + ZH_TW_FILES).
 * 4. In components: `const { t, tn } = useUiText()`; outside React render
 *    (notices, helpers): `uiText()` / `uiPlural()`. Never compare locales in
 *    components, never build sentences from fragments without a key.
 * Book content, titles, folder names and technical error details are data,
 * not messages.
 */
import { common } from "./catalogs/common";
import { folder } from "./catalogs/folder";
import { language } from "./catalogs/language";
import { reader } from "./catalogs/reader";
import { startup } from "./catalogs/startup";
import { titlebar } from "./catalogs/titlebar";
import { footer } from "./catalogs/footer";
import { sidebar } from "./catalogs/sidebar";
import { notes } from "./catalogs/notes";
import { imageViewer } from "./catalogs/imageViewer";
import { search } from "./catalogs/search";
import { aa } from "./catalogs/aa";
import { fonts } from "./catalogs/fonts";
import { display } from "./catalogs/display";
import { about } from "./catalogs/about";
import { releaseNotes } from "./catalogs/releaseNotes";
import { cache } from "./catalogs/cache";
import { libraryLocation } from "./catalogs/libraryLocation";
import { saveFile } from "./catalogs/saveFile";
import { bookExport } from "./catalogs/bookExport";
import { readestImport } from "./catalogs/readestImport";
import { koreaderImport } from "./catalogs/koreaderImport";
import { share } from "./catalogs/share";
import { importProgress } from "./catalogs/importProgress";
import { lan } from "./catalogs/lan";
import { lanPanel } from "./catalogs/lanPanel";
import { folderImport } from "./catalogs/folderImport";
import { shelf } from "./catalogs/shelf";
import { shelfFolder } from "./catalogs/shelfFolder";
import { shelfMenu } from "./catalogs/shelfMenu";
import { shelfMain } from "./catalogs/shelfMain";
import { spatialShelf } from "./catalogs/spatialShelf";
import { shelfSettings } from "./catalogs/shelfSettings";
import { notice } from "./catalogs/notice";
import { appUi } from "./catalogs/appUi";
import { readerMisc } from "./catalogs/readerMisc";
import { tapRegions } from "./catalogs/tapRegions";
import { log } from "./catalogs/log";
import { cloudSync } from "./catalogs/cloudSync";
import { readingLetter } from "./catalogs/readingLetter";
import { bookStructure } from "./catalogs/bookStructure";
import { readerGuide } from "./catalogs/readerGuide";
import { byokAi } from "./catalogs/byokAi";
import { tts } from "./catalogs/tts";
import { bookReview } from "./catalogs/bookReview";
import { extensions } from "./catalogs/extensions";
import commonEn from "./en/common.json";
import folderEn from "./en/folder.json";
import languageEn from "./en/language.json";
import readerEn from "./en/reader.json";
import startupEn from "./en/startup.json";
import titlebarEn from "./en/titlebar.json";
import footerEn from "./en/footer.json";
import sidebarEn from "./en/sidebar.json";
import notesEn from "./en/notes.json";
import imageViewerEn from "./en/imageViewer.json";
import searchEn from "./en/search.json";
import aaEn from "./en/aa.json";
import fontsEn from "./en/fonts.json";
import displayEn from "./en/display.json";
import aboutEn from "./en/about.json";
import releaseNotesEn from "./en/releaseNotes.json";
import cacheEn from "./en/cache.json";
import libraryLocationEn from "./en/libraryLocation.json";
import saveFileEn from "./en/saveFile.json";
import bookExportEn from "./en/bookExport.json";
import readestImportEn from "./en/readestImport.json";
import koreaderImportEn from "./en/koreaderImport.json";
import shareEn from "./en/share.json";
import importProgressEn from "./en/importProgress.json";
import lanEn from "./en/lan.json";
import lanPanelEn from "./en/lanPanel.json";
import folderImportEn from "./en/folderImport.json";
import shelfEn from "./en/shelf.json";
import shelfFolderEn from "./en/shelfFolder.json";
import shelfMenuEn from "./en/shelfMenu.json";
import shelfMainEn from "./en/shelfMain.json";
import spatialShelfEn from "./en/spatialShelf.json";
import shelfSettingsEn from "./en/shelfSettings.json";
import noticeEn from "./en/notice.json";
import appUiEn from "./en/appUi.json";
import readerMiscEn from "./en/readerMisc.json";
import tapRegionsEn from "./en/tapRegions.json";
import logEn from "./en/log.json";
import cloudSyncEn from "./en/cloudSync.json";
import readingLetterEn from "./en/readingLetter.json";
import bookStructureEn from "./en/bookStructure.json";
import readerGuideEn from "./en/readerGuide.json";
import byokAiEn from "./en/byokAi.json";
import ttsEn from "./en/tts.json";
import bookReviewEn from "./en/bookReview.json";
import extensionsEn from "./en/extensions.json";
import commonZhTW from "./zh-TW/common.json";
import folderZhTW from "./zh-TW/folder.json";
import languageZhTW from "./zh-TW/language.json";
import readerZhTW from "./zh-TW/reader.json";
import startupZhTW from "./zh-TW/startup.json";
import titlebarZhTW from "./zh-TW/titlebar.json";
import footerZhTW from "./zh-TW/footer.json";
import sidebarZhTW from "./zh-TW/sidebar.json";
import notesZhTW from "./zh-TW/notes.json";
import imageViewerZhTW from "./zh-TW/imageViewer.json";
import searchZhTW from "./zh-TW/search.json";
import aaZhTW from "./zh-TW/aa.json";
import fontsZhTW from "./zh-TW/fonts.json";
import displayZhTW from "./zh-TW/display.json";
import aboutZhTW from "./zh-TW/about.json";
import releaseNotesZhTW from "./zh-TW/releaseNotes.json";
import cacheZhTW from "./zh-TW/cache.json";
import libraryLocationZhTW from "./zh-TW/libraryLocation.json";
import saveFileZhTW from "./zh-TW/saveFile.json";
import bookExportZhTW from "./zh-TW/bookExport.json";
import readestImportZhTW from "./zh-TW/readestImport.json";
import koreaderImportZhTW from "./zh-TW/koreaderImport.json";
import shareZhTW from "./zh-TW/share.json";
import importProgressZhTW from "./zh-TW/importProgress.json";
import lanZhTW from "./zh-TW/lan.json";
import lanPanelZhTW from "./zh-TW/lanPanel.json";
import folderImportZhTW from "./zh-TW/folderImport.json";
import shelfZhTW from "./zh-TW/shelf.json";
import shelfFolderZhTW from "./zh-TW/shelfFolder.json";
import shelfMenuZhTW from "./zh-TW/shelfMenu.json";
import shelfMainZhTW from "./zh-TW/shelfMain.json";
import spatialShelfZhTW from "./zh-TW/spatialShelf.json";
import shelfSettingsZhTW from "./zh-TW/shelfSettings.json";
import noticeZhTW from "./zh-TW/notice.json";
import appUiZhTW from "./zh-TW/appUi.json";
import readerMiscZhTW from "./zh-TW/readerMisc.json";
import tapRegionsZhTW from "./zh-TW/tapRegions.json";
import logZhTW from "./zh-TW/log.json";
import cloudSyncZhTW from "./zh-TW/cloudSync.json";
import readingLetterZhTW from "./zh-TW/readingLetter.json";
import bookStructureZhTW from "./zh-TW/bookStructure.json";
import readerGuideZhTW from "./zh-TW/readerGuide.json";
import byokAiZhTW from "./zh-TW/byokAi.json";
import ttsZhTW from "./zh-TW/tts.json";
import bookReviewZhTW from "./zh-TW/bookReview.json";
import extensionsZhTW from "./zh-TW/extensions.json";

export const CATALOGS = [common, folder, language, reader, startup, titlebar, footer, sidebar, notes, imageViewer, search, aa, fonts, display, about, releaseNotes, cache, libraryLocation, saveFile, bookExport, readestImport, koreaderImport, share, importProgress, lan, lanPanel, folderImport, shelf, shelfFolder, shelfMenu, shelfMain, spatialShelf, shelfSettings, notice, appUi, readerMisc, tapRegions, log, cloudSync, readingLetter, bookStructure, readerGuide, byokAi, tts, bookReview, extensions] as const;

export const zhCN = {
  ...common.zh,
  ...folder.zh,
  ...language.zh,
  ...reader.zh,
  ...startup.zh,
  ...titlebar.zh,
  ...footer.zh,
  ...sidebar.zh,
  ...notes.zh,
  ...imageViewer.zh,
  ...search.zh,
  ...aa.zh,
  ...fonts.zh,
  ...display.zh,
  ...about.zh,
  ...releaseNotes.zh,
  ...cache.zh,
  ...libraryLocation.zh,
  ...saveFile.zh,
  ...bookExport.zh,
  ...readestImport.zh,
  ...koreaderImport.zh,
  ...share.zh,
  ...importProgress.zh,
  ...lan.zh,
  ...lanPanel.zh,
  ...folderImport.zh,
  ...shelf.zh,
  ...shelfFolder.zh,
  ...shelfMenu.zh,
  ...shelfMain.zh,
  ...spatialShelf.zh,
  ...shelfSettings.zh,
  ...notice.zh,
  ...appUi.zh,
  ...readerMisc.zh,
  ...tapRegions.zh,
  ...log.zh,
  ...cloudSync.zh,
  ...readingLetter.zh,
  ...bookStructure.zh,
  ...readerGuide.zh,
  ...byokAi.zh,
  ...tts.zh,
  ...bookReview.zh,
  ...extensions.zh,
};

export type MessageKey = keyof typeof zhCN;

/** Translator-owned data; missing or empty entries fall back to Chinese at runtime. */
export const en: Partial<Record<MessageKey, string>> = {
  ...commonEn,
  ...folderEn,
  ...languageEn,
  ...readerEn,
  ...startupEn,
  ...titlebarEn,
  ...footerEn,
  ...sidebarEn,
  ...notesEn,
  ...imageViewerEn,
  ...searchEn,
  ...aaEn,
  ...fontsEn,
  ...displayEn,
  ...aboutEn,
  ...releaseNotesEn,
  ...cacheEn,
  ...libraryLocationEn,
  ...saveFileEn,
  ...bookExportEn,
  ...readestImportEn,
  ...koreaderImportEn,
  ...shareEn,
  ...importProgressEn,
  ...lanEn,
  ...lanPanelEn,
  ...folderImportEn,
  ...shelfEn,
  ...shelfFolderEn,
  ...shelfMenuEn,
  ...shelfMainEn,
  ...spatialShelfEn,
  ...shelfSettingsEn,
  ...noticeEn,
  ...appUiEn,
  ...readerMiscEn,
  ...tapRegionsEn,
  ...logEn,
  ...cloudSyncEn,
  ...readingLetterEn,
  ...bookStructureEn,
  ...readerGuideEn,
  ...byokAiEn,
  ...ttsEn,
  ...bookReviewEn,
  ...extensionsEn,
};

/** Namespace → English file contents, for the integrity test and translation tooling. */
export const EN_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  common: commonEn,
  folder: folderEn,
  language: languageEn,
  reader: readerEn,
  startup: startupEn,
  titlebar: titlebarEn,
  footer: footerEn,
  sidebar: sidebarEn,
  notes: notesEn,
  imageViewer: imageViewerEn,
  search: searchEn,
  aa: aaEn,
  fonts: fontsEn,
  display: displayEn,
  about: aboutEn,
  releaseNotes: releaseNotesEn,
  cache: cacheEn,
  libraryLocation: libraryLocationEn,
  saveFile: saveFileEn,
  bookExport: bookExportEn,
  readestImport: readestImportEn,
  koreaderImport: koreaderImportEn,
  share: shareEn,
  importProgress: importProgressEn,
  lan: lanEn,
  lanPanel: lanPanelEn,
  folderImport: folderImportEn,
  shelf: shelfEn,
  shelfFolder: shelfFolderEn,
  shelfMenu: shelfMenuEn,
  shelfMain: shelfMainEn,
  spatialShelf: spatialShelfEn,
  shelfSettings: shelfSettingsEn,
  notice: noticeEn,
  appUi: appUiEn,
  readerMisc: readerMiscEn,
  tapRegions: tapRegionsEn,
  log: logEn,
  cloudSync: cloudSyncEn,
  readingLetter: readingLetterEn,
  bookStructure: bookStructureEn,
  readerGuide: readerGuideEn,
  byokAi: byokAiEn,
  tts: ttsEn,
  bookReview: bookReviewEn,
  extensions: extensionsEn,
};

/** Traditional Chinese (Taiwan wording); missing or empty entries fall back to Simplified at runtime. */
export const zhTW: Partial<Record<MessageKey, string>> = {
  ...commonZhTW,
  ...folderZhTW,
  ...languageZhTW,
  ...readerZhTW,
  ...startupZhTW,
  ...titlebarZhTW,
  ...footerZhTW,
  ...sidebarZhTW,
  ...notesZhTW,
  ...imageViewerZhTW,
  ...searchZhTW,
  ...aaZhTW,
  ...fontsZhTW,
  ...displayZhTW,
  ...aboutZhTW,
  ...releaseNotesZhTW,
  ...cacheZhTW,
  ...libraryLocationZhTW,
  ...saveFileZhTW,
  ...bookExportZhTW,
  ...readestImportZhTW,
  ...koreaderImportZhTW,
  ...shareZhTW,
  ...importProgressZhTW,
  ...lanZhTW,
  ...lanPanelZhTW,
  ...folderImportZhTW,
  ...shelfZhTW,
  ...shelfFolderZhTW,
  ...shelfMenuZhTW,
  ...shelfMainZhTW,
  ...spatialShelfZhTW,
  ...shelfSettingsZhTW,
  ...noticeZhTW,
  ...appUiZhTW,
  ...readerMiscZhTW,
  ...tapRegionsZhTW,
  ...logZhTW,
  ...cloudSyncZhTW,
  ...readingLetterZhTW,
  ...bookStructureZhTW,
  ...readerGuideZhTW,
  ...byokAiZhTW,
  ...ttsZhTW,
  ...bookReviewZhTW,
  ...extensionsZhTW,
};

/** Namespace → Traditional Chinese file contents. */
export const ZH_TW_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  common: commonZhTW,
  folder: folderZhTW,
  language: languageZhTW,
  reader: readerZhTW,
  startup: startupZhTW,
  titlebar: titlebarZhTW,
  footer: footerZhTW,
  sidebar: sidebarZhTW,
  notes: notesZhTW,
  imageViewer: imageViewerZhTW,
  search: searchZhTW,
  aa: aaZhTW,
  fonts: fontsZhTW,
  display: displayZhTW,
  about: aboutZhTW,
  releaseNotes: releaseNotesZhTW,
  cache: cacheZhTW,
  libraryLocation: libraryLocationZhTW,
  saveFile: saveFileZhTW,
  bookExport: bookExportZhTW,
  readestImport: readestImportZhTW,
  koreaderImport: koreaderImportZhTW,
  share: shareZhTW,
  importProgress: importProgressZhTW,
  lan: lanZhTW,
  lanPanel: lanPanelZhTW,
  folderImport: folderImportZhTW,
  shelf: shelfZhTW,
  shelfFolder: shelfFolderZhTW,
  shelfMenu: shelfMenuZhTW,
  shelfMain: shelfMainZhTW,
  spatialShelf: spatialShelfZhTW,
  shelfSettings: shelfSettingsZhTW,
  notice: noticeZhTW,
  appUi: appUiZhTW,
  readerMisc: readerMiscZhTW,
  tapRegions: tapRegionsZhTW,
  log: logZhTW,
  cloudSync: cloudSyncZhTW,
  readingLetter: readingLetterZhTW,
  bookStructure: bookStructureZhTW,
  readerGuide: readerGuideZhTW,
  byokAi: byokAiZhTW,
  tts: ttsZhTW,
  bookReview: bookReviewZhTW,
  extensions: extensionsZhTW,
};
