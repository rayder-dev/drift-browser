// The JavaScript that runs inside pages, as plain text bundled into the main process.
// Extracted once from the Rust build by scripts/extract-injected.mjs; these files are now the source.
import feedsDetect from "./feedsDetect.inject.js";
import find from "./find.inject.js";
import linkStatus from "./linkStatus.inject.js";
import mediaControl from "./mediaControl.inject.js";
import pageIndexExtract from "./pageIndexExtract.inject.js";
import pipInstall from "./pipInstall.inject.js";
import pipSuppress from "./pipSuppress.inject.js";
import pipTrigger from "./pipTrigger.inject.js";
import suspension from "./suspension.inject.js";
import throttle from "./throttle.inject.js";
import translationCollect from "./translationCollect.inject.js";
import translationPending from "./translationPending.inject.js";
import translationRevert from "./translationRevert.inject.js";
import translationSample from "./translationSample.inject.js";
import translationSelection from "./translationSelection.inject.js";
import translationWatch from "./translationWatch.inject.js";
import cookieBannersUnlock from "./cookieBannersUnlock.inject.js";
import videoAdsSkip from "./videoAdsSkip.inject.js";
import youtubeAdsBlock from "./youtubeAdsBlock.inject.js";
import autoplay from "./autoplay.inject.js";
import darkMode from "./darkMode.inject.js";
import fingerprint from "./fingerprint.inject.js";
import proceduralInterpreter from "./proceduralInterpreter.inject.js";
import webrtc from "./webrtc.inject.js";
import readingExtract from "./readingExtract.inject.js";

export const INJECTED = {
  readingExtract, autoplay, darkMode, fingerprint, proceduralInterpreter, webrtc,
  feedsDetect, find, linkStatus, mediaControl, pageIndexExtract, pipInstall, pipSuppress, pipTrigger, suspension, throttle,
  translationCollect, translationPending, translationRevert, translationSample, translationSelection, translationWatch,
  cookieBannersUnlock, videoAdsSkip, youtubeAdsBlock,
} as const;
