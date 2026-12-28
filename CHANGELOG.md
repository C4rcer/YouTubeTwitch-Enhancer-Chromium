# Changelog

Chromium releases now use the same version numbers as the Firefox
extension for the same feature set. The two entries below originally
shipped from this repo as "4.8.0" and "4.8.1"; they correspond to
Firefox 4.7.1 and 4.7.2 and have been renumbered to match (nothing was
ever published to the Chrome Web Store under the old numbers).

## 4.9.2 - 2026-12-28

### Changed

- Switching browser sync off now also removes the shared copy of the lists from your browser account. Until now it stayed there, and what you removed while sync was off came back when you switched it on again. The lists on the computer stay. A computer that still syncs puts its own lists back.
- The settings, the welcome page and the documents name everything that syncs: collections, and Twitch favourites and groups, besides the block lists.

### Fixed

- Twitch's "Next clip" and "Previous clip" buttons and its clips leaderboard counted as making a clip.
- Ctrl+right-click hid a video while the add-on was switched off.
- A video that was taken off the watched list was not counted again when it was replayed in the same tab.
- The chapter shortcuts said "Next chapter" where there was none. They now say "No next chapter" or "No previous chapter".
- The text for bug reports ("Copy redacted diagnostics") held the name of your playback profile. It now says "default" or "custom".
- Twitch settings: names that are pages of Twitch and not channels, such as "inventory", are refused.
- Moving a Twitch sidebar group to the top or the bottom sent the keyboard to the "New group name" box.

### Validation

- The Firefox 4.9.2 also repairs tabs that are open during an update. Chrome does not put a new version into open tabs, so there is nothing to repair here: they need a reload, as before.
- Live on 2026-12-28 in a throwaway headless Chrome profile, muted and signed out: sync switched on, off and on again, the chapter shortcuts on a video with chapters and on one without, and the player panel and chat overlay on a live Twitch channel.
- Not tried: sync between computers that are signed in to an account.
- Full suite passes 599/599. No new permissions.

## 4.9.0 - 2026-12-24

### Added

- **Hide collaborations with blocked channels** (YouTube settings page, off by default). A video that several channels made together belongs to the channel that uploaded it, and a blocked channel's own collaborations are always hidden. With this on, other channels' videos go too when a blocked channel takes part in them.
- **Hide live streams, upcoming videos, and videos shorter or longer than a number of minutes** (YouTube settings page, all off by default). They leave Home, Subscriptions, search and the suggestions. Channel pages, playlists and your own lists stay complete. The badges are told apart by YouTube's own classes and by their numbers, not by words, so it works in every interface language.
- **Keep the original audio** (YouTube settings page, off by default). YouTube starts some videos with a dub in your language. With this on, the add-on switches such a video to the language it was made in. An audio track you pick yourself stays.
- The playback panel on Twitch has a checkbox for hiding the chat overlay while the mouse rests. The setting existed, but nothing could change it.

### Fixed: sound

- A saved volume boost, or the compressor, only came on at the first click or key press in the page. A video that started by itself, for example in a tab that was opened in the background, played quieter until then and jumped up at that click. Both are now on from the first moment, as soon as the browser lets the page make sound.
- With a saved boost or the compressor on, Twitch clips lost their sound at the first click. A clip is a file from another site, and the browser gives add-ons nothing but silence for such files. Clips now keep their own sound, and the boost slider says that it is off there.
- Muting the Twitch player, moving the volume in a second Twitch tab, or scrolling the page with the arrow keys erased the saved boost.
- The compressor button shows what you hear: on a player whose sound cannot be used, such as a clip, it says off, and pressing it there no longer switches the compressor off everywhere.
- A flick on a touchpad over the YouTube player went straight to 0% or to a 250% boost, and the player's menus could not be scrolled. Small scrolls now add up to steps. On the other hand a mouse wheel set to one or two lines a notch did nothing over the Twitch player.

### Fixed: YouTube, what is hidden

- Collaborations. Videos that a blocked channel made with others still showed when that channel is not a verified one. "Block channel" on such a video saved a channel by the name of "A and B". Now the uploader counts, read from YouTube's own data behind the tile, with the channel's ID.
- On the phone site (m.youtube.com) the page never says whose video plays after the first tap on another one, and the add-on went on with the channel of the first video. So a blocked channel's video played, and the speed of a channel and the SponsorBlock whitelist went by the wrong channel. The player itself is asked now.
- The black panel over a blocked channel's video is there half a second after a click instead of more than a second.
- YouTube changed the head of its channel pages. "Watched N / total" was gone, watched videos were no longer credited to the channel, and "Block channel" on a channel's own videos found no channel.
- The History page, and other pages with your own lists, lost their watched videos. Playlists and Mixes disappeared when their first video had been watched.
- Keywords written as /word/g only hid every second match. Patterns longer than 200 characters were cut without a word and then matched nothing. Up to 2,000 characters work now, and a longer one is refused with a message.
- A channel that only shares its display name with a blocked one is no longer hidden. A block made by handle or address now also reaches the sidebar and the end screen, where YouTube shows the name only. Handles with letters of other scripts were cut short and are read in full.
- "Members only" is recognised in every interface language.
- A stream opened at youtube.com/live/..., the address YouTube's Share button gives, or at a channel's own /live address was not taken for a video page. A blocked channel's stream played there, at the second one behind the black panel, and the boost, the speeds, SponsorBlock and the buttons in the player were missing for everyone.
- "Block channel" and "Hide this video" no longer appear in menus that have nothing to do with a video.
- A comment thread hidden by a keyword stayed hidden when YouTube used its place for another comment.

### Fixed: YouTube, the player

- A speed, caption or compressor setting changed by hand was undone by any other video on the page, and by every ad break.
- The speed of one channel, or of a channel's playback profile, stayed on for the next channel's video, for a live stream, and after the add-on was switched off. "Remember speed per channel" can now also remember 1x when your default speed is another.
- Ads. An ad that played to its end marked the video as watched, so a video you had only opened disappeared from the feeds. SponsorBlock and the A-B loop acted on the ad as if it were the video.
- The "Mute / unmute" shortcut went past YouTube's player: its button still showed sound, and its own "m" key then needed two presses.
- SponsorBlock. One slow lookup switched it off for every later video in the tab, and one that failed was remembered as "no segments" until the page was reloaded. "Unskip" was forgotten as soon as anything was saved. Lookups send five characters of the video's hash, as the service now asks for.
- The dislike count of one video could stay on the next. DeArrow gave playlists the title and thumbnail of their first video. "Never pause me" did nothing in a background tab, which is where the prompt appears. "Auto max quality" overrode the quality of a playback profile.
- Transcript workspace. It did not open YouTube's transcript on today's page, and closed itself instead. It now does, loads the next video's words by itself while it is open, never shows the words of the video before, and reads captions with styled text once instead of twice. Chapters no longer appear twice.
- Collections. The Subscriptions filter froze the tab with about a hundred channels or more in the lists (168 ms per pass at 500 channels, now 1.7 ms). Its toolbar and the button on channel pages are back on today's pages, a change made in another tab is no longer overwritten, and importing a wrong file no longer deletes everything.

### Fixed: Twitch

- Folding the left sidebar, which Twitch also does by itself in a narrow window, hid every channel in it until the page was reloaded.
- With the chat overlay on, changing the channel left the page without any chat until it was reloaded. The overlay now stays with you.
- "All (favourites first)" did not put favourites first, and the sidebar's search box hid itself when the first channel did not match.
- Drops were not claimed when the inventory was reached by a click inside the page, and the same "Claim" button was pressed again and again. "Claimed Moment" came up every five seconds.
- After a change of channel the uptime was missing for five minutes, the old channel's emotes were drawn into the new chat for a while, and the lines already in chat skipped the filters. With emotes in a line, the chat filters read its words in the wrong order. A provider of emotes that failed once stayed out until the next channel.
- The player's recovery jumped streams that were already playing again, and wrote to storage every 2.5 seconds for as long as a player stayed dead. The "Live" button could stop the stream, and now goes to two seconds behind live.
- "Share clip" sent whatever was half written in the chat box along with the link.
- Anonymous chat, switched on while no Twitch page was open, did not hold on the first one you opened: that page still joined the chat with your name.
- Blocked categories still showed in the sidebar, and names with "&", accents or letters of other scripts stayed in the Browse grid.

### Fixed: your lists and settings

- One failed read of the browser's storage at the start of a page, followed by any save, could replace all lists with empty ones. The read is repeated now, and a page that could not read never writes over what is stored.
- Browser sync threw away the lists of the computer that synced second, and removed entries came back. Lists changed in two places are now joined entry by entry. Please update the add-on on all your computers: 4.8.17 and older still replace the shared list. More than 100 KB cannot be shared; the lists on each computer stay complete.
- Two open YouTube tabs could write to storage in turns without end.
- Private windows: nothing is recorded by itself there any more, neither watched videos nor the speed of a channel, nor your last clip.
- "Undo" in "Recent actions" takes back only what that action changed. It used to drop everything added since, and was greyed out for long lists.
- Settings pages. In Basic view no message was ever visible, so a failed save looked like a saved one. The Tab key could not leave a shortcut field. Lists lost ticked rows and the keyboard's place after every change, unsaved edits were thrown away when anything else was saved, and the thirteenth preset disappeared without a word. "Remove selected" and "Clear everything" now say exactly what goes.
- "@name" in the blocked chat users never matched. An imported entry with a number as its name stopped the whole script.

### Changed

- "Hide ads, promos & nudges" leaves YouTube's crisis-help and information panels where they are. It used to hide them with the ads.
- Colours of buttons, badges and field borders on both settings pages and in the popup are strong enough to read (37 of 125 pairs were below the usual limit of 4.5 to 1). Every control the add-on puts on YouTube and Twitch has a name for screen readers and says whether it is on, and messages are read out.
- An open YouTube channel page costs about 320 element searches a minute at rest instead of 337,000. Merging two lists of 20,000 channels takes 0.08 seconds instead of 10.

### Validation

- The fixes are those of the Firefox version 4.9.0, seen live there on 2026-12-23 and 24 on youtube.com, m.youtube.com and twitch.tv. What depends on the browser was looked at again in muted headless Chrome 153 with this extension, signed out.
  - A blocked channel (KSI): its own collaborations were hidden beside a video, with the new option the others in which it takes part as well. The black panel over a blocked channel's collaboration came 0.57 seconds after the click, the page itself after 1.06. A channel page read "Watched 0 / 8000" and "2 / 8000" after two marks.
  - A video with a German dub played "de.3" without "Keep the original audio" and the original "en-US.4" with it. One channel's 2x was not there on the next channel's video, nor after the extension was switched off.
  - A video in a background tab, then shown, kept one volume. The boost went 150, 155, 160, 155% with the wheel.
  - Twitch: with a saved boost a clip was not routed and kept its sound, also when it was opened inside the page from a boosted stream. Anonymous chat, switched on while no Twitch page was open, was in place about 0.6 seconds before the first page joined the chat. The chat overlay went along to the next channel, and the sidebar kept its channels folded and in a narrow window.
  - Streams opened at `/live/<id>` and `/@name/live`: a blocked channel's was covered and paused, the others played with all our player buttons. The mute shortcut and YouTube's own mute button stayed in step.
- Not checked: Twitch signed in, two real computers with browser sync, a premiere or a scheduled stream in the feeds (none was met). Edge and Opera.
- Known and unchanged: a Twitch playback profile can only set the highest quality, and the recovery's step down in quality finds nothing to press, because Twitch only has these choices in the page while its quality menu is open. Tabs that were open during an update keep the old copy of the extension until they are reloaded.
- Full suite passes 581/581 (180 before).

## 4.8.17 - 2026-11-27

Brings this repo to the Firefox 4.8.17 feature set, apart from that version's "More free add-ons" card; the Firefox CHANGELOG has the full story.

### Added

- **Scroll over the Twitch player for volume.** The wheel changes Twitch's volume in steps of 5%, and above 100% the volume boost, up to 500%. It goes through Twitch's own slider, so the slider follows and Twitch saves the level. The page does not scroll while the pointer is on the player. The front-page player and the mini player are left alone, and so are the player's menus and this extension's chat overlay. Chrome reports every wheel in pixels: those add up to steps, one per notch. New setting "Scroll over the player for volume" on the Twitch settings page, on by default.
- **Scroll volume through extension overlays** (Twitch settings page, off by default). A channel's interactive extension overlay is a frame over the whole video, and a wheel event over it never reaches the page. With this setting on, the mouse passes through those overlays: the wheel reaches the player, and the overlays can no longer be clicked.

### Fixed

- On Twitch, the Cheer button covered the end of what you typed in chat while third-party emotes were on. The extension's emote button made Twitch's button group 34 px wider than the room Twitch keeps clear in the text. The text now stops short by that button's width.
- The volume shortcuts from "Input actions" set the Twitch player's volume on the video element only, so Twitch's slider and its saved level stayed behind. They now go through Twitch's slider. The boost slider does the same when it sets Twitch's volume to 100%.

### Not ported

- The "More free add-ons" card of Firefox 4.8.17: the add-ons it lists are Firefox add-ons. `src/settings-enhancements.js`, `src/ui.css`, `src/options.html`, `src/twitch-options.html` (apart from the two new toggles) and `src/popup.html` therefore differ from Firefox in those places, and `src/more-addons.js`, `src/more-addons-card.js` and `tests/more-addons.test.js` do not exist here.

### Validation

- Checked on 2026-11-27 on twitch.tv, signed out, in a throwaway headless Chrome 153 profile with this tree loaded unpacked through CDP `Extensions.loadUnpacked`, muted, with wheel input sent through CDP `Input.dispatchMouseEvent`.
  - Chat input, third-party emotes switched on: the editor was 215 px wide and text put into it stopped 3 px past the left edge of the Cheer button, which is what Twitch's own two buttons leave. As installed (emotes off, no extra button) the editor was 249 px wide with the same 3 px.
  - On a channel with an extension overlay frame the size of the player, as installed: two notches over the video changed nothing, because the wheel went into the frame.
  - With "Scroll volume through extension overlays" on: 50% to 55%, down to 45%, up to 100%, on to a 110% boost, back to 95%; after Twitch's mute button, eight notches up ended at 40%, unmuted. Ten touchpad scrolls of 12 px added up to two steps. Each step moved Twitch's slider and its saved `volume`, and a reload came back at the last level. The wheel over the stream title scrolled the page and left the volume alone.
- Not checked in Chrome: Twitch signed in, a channel without an extension overlay, the mini player and the front page (both checked in Firefox), and the "Input actions" shortcuts.
- Fourteen regressions came over from Firefox: twelve in `tests/twitch.test.js`, two in `tests/player-controls.test.js`. Full suite passes 180/180.

## 4.8.16 - 2026-11-27

Brings this repo to the Firefox 4.8.16 feature set; the Firefox CHANGELOG has the full story.

### Fixed

- The volume boost and the compressor never checked whether something else already had the player's sound in a Web Audio graph: another extension, or the copy of this one that an update left behind, whose graph keeps playing. On both sites such a player is now left alone. The boost slider is greyed out and reads "off", or "reload" after an update, its tooltip says who has the sound, and trying to boost or to switch the compressor on shows the same in a notice. A saved boost is kept for the players where it works. The Twitch side now sets the same `data-ytb-boost-wired` marker on the video as the YouTube side, and builds its own boost slider after an update instead of reusing the old copy's.
- Where the browser refuses a second route with an error, that attempt used to pass silently: the slider went up and the setting was saved with nothing happening, and on Twitch the compressor reported "on". The refusal is now remembered for that player and shown the same way.

### Validation

- Same code as Firefox 4.8.16 for this change, brought over by a three-way merge per file. The measurements and the live checks with a second add-on were done in Firefox only (see its CHANGELOG): there a second route is not refused, and both graphs play.
- Checked on 2026-11-27 in a throwaway headless Chrome 153 profile with the built package unpacked, loaded through CDP `Extensions.loadUnpacked`, on local stand-ins for a Twitch channel page and a YouTube watch page (every host name resolved to the test machine). Alone, the boost went to 110% and the compressor switched on, on both pages. Chrome's refusal of a second source node does reach across two extensions: a small test extension that routes the player got `InvalidStateError` once this one had routed it. With the test extension routing first, the boost slider read "off" and was disabled, the notice gave the reason, the compressor stayed off and the saved boost stayed at 100%, on both pages. The released 4.8.15 in the same test moved its slider to 110% and then 120% and saved that with nothing happening, and on Twitch reported the compressor as on.
- Not checked: the real twitch.tv and youtube.com pages, and an update of the extension while a boosted page is open.
- The thirteen Firefox regressions came across unchanged, seven in `tests/content-filter.test.js` and six in `tests/twitch.test.js`. The content-filter harness now also takes extra elements by id. Full suite passes 166/166.

## 4.8.15 - 2026-11-19

Brings this repo to the Firefox 4.8.15 feature set; the Firefox CHANGELOG has the full story.

### Fixed

- The volume boost slider never appeared on loud videos. YouTube's loudness normalization plays a loud master below full volume with its slider at 100%, and the slider's check read the element's volume. On those videos the boost also forced the element to full volume, so 105% came out about 2.1 times as loud as 100%. The boost slider, scroll-for-volume, playback profiles and the volume shortcuts now read and set YouTube's own volume, and the boost multiplies YouTube's normalized level. Same fix as Firefox 4.8.15. Here the isolated world reaches the player through two new synchronous requests to `page-quality.js`, `ytb-volume-query` and `ytb-volume-set`. They fall back to the slider's `aria-valuenow`, then the element.

### Validation

- Checked end to end on 2026-11-19 in a throwaway headless Chrome 153 profile with the unpacked extension, loaded through CDP `Extensions.loadUnpacked`. On NU75uz0b8EU (+6.08 dB, element 0.497 at YouTube's 100%), the slider showed at 100%. One scroll up gave a 105% boost with the element still at 0.497, so the set request crossed into the MAIN world rather than falling back to the element. Two scrolls down set YouTube's volume to 95 (element 0.472) and hid the slider.
- The Firefox 4.8.15 regressions came across, plus a Chromium one for each side of the bridge: the MAIN-world helper in `tests/page-quality.test.js`, and the isolated world in the content-filter test, against the real `page-quality.js`, and in the player-controls test. The content-filter harness's `CustomEvent` now keeps `detail`. Full suite passes 153/153.

## 4.8.14 - 2026-11-16

Brings this repo to the Firefox 4.8.14 feature set; the Firefox CHANGELOG has the full story.

### Fixed

- Return YouTube Dislike showed no counts on m.youtube.com, the site mobile browsers get. The add-on only looked inside desktop's `ytd-watch-metadata`. With RYD on, m.youtube.com's icon-only dislike button now gets RYD's count, and its like button gets YouTube's own count from the button's label, falling back to RYD's. Desktop is unchanged. Same code as Firefox 4.8.14.

### Validation

- The Firefox change and its three regressions came across unchanged (the RYD code was identical in both repos), and the content-filter harness gained the same `sendMessage` option. Full suite passes 147/147. Checked live only in Firefox, with a Firefox for Android user agent on m.youtube.com; not run in a Chromium browser.

## 4.8.13 - 2026-11-12

Brings this repo to the Firefox 4.8.13 feature set (Firefox 4.8.12 and 4.8.13); the Firefox CHANGELOG has the full story behind each fix.

### Added

- A "Rate it on the Chrome Web Store" link beside the existing Ko-fi link in the popup, both settings pages and the welcome page. It opens the extension's store page in a new tab, and nothing is sent unless you click it. Same as the Firefox 4.8.12 rating link, which points at addons.mozilla.org.

### Fixed

- Channel points auto-claim no longer clicks Twitch's disabled "Claim Bonus" button (the grey chest) or announces "Claimed channel points" every 5 seconds while nothing is being claimed. Each click is followed to its outcome: "Claimed channel points" once Twitch removes the bonus, "Twitch couldn't claim the channel points bonus" after its error state, and one "Twitch hasn't confirmed the channel points claim" if the button stays disabled for 30 seconds (as happens when `k.twitchcdn.net`, Twitch's anti-bot script host, is blocked). Matches Firefox 4.8.12; the four regressions in `tests/twitch.test.js` came across unchanged.
- Live streams were sped up by the default playback speed, a remembered per-channel speed and playback profiles, and with "Hide already-watched videos" on they were recorded as watched as soon as they played. YouTube no longer sets the `ytp-live` class on `#movie_player` that the live check relied on, and profiles had never checked for YouTube live streams. Same fix as Firefox 4.8.13: the player API's `isLive`, trusted only once the player is on the video in the address bar, with the time display's `ytp-live` switch as the fallback. This build's isolated content scripts can't call the player API, so `page-quality.js` (MAIN world) answers a `ytb-live-query` DOM event with a `ytb-live-data` event carrying `getVideoData()`'s video ID and live flag as a JSON string. It replies inside the query's `dispatchEvent()` call, so the check stays synchronous and needs no message round trip or DOM attribute.

### Validation

- Live-stream fix, checked end to end on 2026-11-09 in a throwaway headless Chrome 153 profile with the unpacked extension, on Lofi Girl's live stream and normal videos reached from its sidebar by in-page navigation. Before the fix, a 1.75x playback profile played the live stream at 1.75x, and a 1.5x default speed played it at 1.5x after going back to it from a normal video. With the fix the live stream stayed at 1x in all four cases (opened directly or by going back, default speed or profile), while the normal videos still got 1.5x and 1.75x. From the content script's isolated world, `#movie_player` exposed no `getVideoData`, and the `ytb-live-query` exchange returned the live stream's ID with `isLive: true` as a string (and `isLive: false` for the normal video).
- The Firefox 4.8.13 regressions came across through `patch` (the content-filter harness takes a `player` option here), plus three Chromium ones: the MAIN-world helper's answer in `tests/page-quality.test.js`, and the isolated-world path in the content-filter and player-controls tests, each against the real or a stand-in `page-quality.js`. All ten fail against the previous Chromium code; the full suite passes 144/144.

## 4.8.11 — 2026-11-04

Brings this repo to the Firefox 4.8.11 feature set; the Firefox CHANGELOG has the full story behind each fix.

### Fixed

- Auto-claim drops silently stopped claiming on the drops inventory page. Twitch changed the inventory claim control from a styled link with the exact text "Claim" to a plain button labelled "Claim Now" with no stable data attributes, so the claim pass (which still ran every 2.5 seconds) never matched anything. The matcher now accepts "Claim Now" as well as "Claim"; all existing guards (stable-attribute match, disabled state, skipping the popover's link to the inventory page) are unchanged. Matches Firefox 4.8.5.
- "Block this Twitch category" now resolves the card you right-clicked, wherever on it you clicked (Browse card tag pills such as "IRL", box art, padding, the home page's featured stream, sidebar cards by name), instead of answering "Couldn't work out which category that is". A right-click on a sidebar card no longer falls through to the watched stream's category, collection shelf headings such as "Just Chatting & IRL" get a message explaining they are not categories, and shelf category cards save a clean name. Same change as the Firefox "Unreleased" fix of 2026-11-01; its regression tests live in the Firefox repo's `tests/twitch.test.js`, which this repo does not have yet.
- The previous video's title could stay under the player beside the current one after the add-on wrote the heading (a DeArrow title, the title repair, or the original put back when DeArrow titles is switched off). The clean-up for the add-on's own stale title text now runs on every pass and as soon as YouTube inserts the new title, whatever the DeArrow setting, instead of only while DeArrow titles is on. Firefox 4.8.9 also removes any title text YouTube's ShadyDOM does not own, which catches text whose markers were cleared; Chromium content scripts cannot see the page-world data that proof needs, so here it stays inert and only the marker-based clean-up applies. Its regression tests live in the Firefox repo's `tests/content-filter.test.js`.
- Auto max quality could leave a video at YouTube's automatic quality, which follows the player's size, for the whole video. It set the quality once and stopped: content.js asked `page-quality.js` until it answered "done", and it answered after its first attempt. After an in-page navigation the player reports the new video with its streams, then about 100 ms later resets its preference to "auto" while it loads that video's formats, which undid that attempt. content.js now asks on every pass, and `page-quality.js` re-applies the highest level until the video plays at it (or five seconds have passed), skips an ad's streams and a player still on the previous video, and afterwards corrects only a fall back to "auto", so a quality you pick by hand is kept. Same fix as Firefox 4.8.10, where the reset was reproduced live; new regressions in `tests/page-quality.test.js` and `tests/content-filter.test.js` replay it and fail against the previous code.
- YouTube search left an empty "Shorts" heading and "Show more" button where each Shorts shelf had been; a `grid-shelf-view-model` holding Shorts is now hidden whole. (Firefox 4.8.6)
- Blocked keywords matched the channel name, view count and age of watch-page sidebar videos, because the title lookup read the whole metadata block; titles are now looked up in priority tiers, and DeArrow writes to the title link. (Firefox 4.8.6)
- One emote provider that never answered held back all third-party emotes. Each lookup now gives up after 8 seconds (the service worker aborts its fetch too), all six run at once, and each provider's emotes appear as soon as it answers. (Firefox 4.8.6)
- The drops auto-claim tab could close before the inventory rendered, and claiming only worked with Twitch in English. The tab now closes 6 seconds after its last claim or after 30 seconds with nothing to claim, never while you're on it, and "Claim Now" is recognised in every Twitch UI language. (Firefox 4.8.6)
- Playback profiles re-applied on every save, undoing manual speed, caption and compressor changes; they now re-apply only when a profile changes, and a profile's volume boost lasts the session on its own. "Remember speed per channel" records the shared speed hotkeys again. (Firefox 4.8.6)
- DeArrow showed a lower-ranked replacement title when the community had voted for the original; only the top-ranked submission counts now. (Firefox 4.8.6)
- Context menu entries could be missing until the next browser restart; they are now built every time the service worker starts. (Firefox 4.8.6)
- Browser sync could fail for block lists with non-Latin names; chunks are now cut by UTF-8 bytes and never inside a character. (Firefox 4.8.6)
- Disliking a video didn't change the Return YouTube Dislike count. The extension never sends votes, so RYD's count can't include yours; the shown count now adds one while your dislike is pressed. (Firefox 4.8.11)

### Performance

- Hidden-video details and undo history moved out of the shared `data` record into their own keys (`ytbHiddenVideoMeta`, `ytbRecentActions`), so frequent saves no longer copy them to every tab. Existing copies move once; the service worker reads the large keys only when there is something to move. (Firefox 4.8.7)
- No wheel listener is attached unless a wheel shortcut is configured, and then only on the player. Caption updates no longer trigger full filtering passes, and a background YouTube tab catches up on watched-history changes once when shown. The uptime chip's dead LD+JSON lookup is gone. (Firefox 4.8.7)

### Validation

- The Firefox regression tests for these changes are ported: `tests/mini-dom.js`, `tests/twitch.test.js` and `tests/background.test.js`, plus new cases in the content-filter, player-controls and common-features tests. They are adapted to Chromium's page-world bridges, the service-worker relay for emote requests, `sendResponse` messaging and emotes being off by default. 30 of them fail against the previous Chromium code, and the full suite passes 130/130. Not yet run in a Chromium browser.

## 4.8.4 — 2026-07-18

Parity with the Firefox 4.8.1 language-coverage fixes and the Firefox
4.8.2 / 4.8.3 / 4.8.4 channel watched-counter fixes, released together
as a single Chrome Web Store update (4.8.0 was the last submission, so
4.8.1 through 4.8.3 have no separate Chromium package).

### Fixed

- Paid / rental badge hiding now recognises Japanese, Korean, Chinese, Russian, Turkish, Polish, and Arabic labels, and keeps localized "free with ads" badges visible, matching the members-only badge's language coverage. It also matches each language's bare "paid" badge ("Kostenpflichtig", 有料, and similar), which appears alongside the buy/rent wording; the German strings were verified against the live storefront.
- The desktop guide's Shorts entry is now also matched by its language-independent /shorts link, and the Japanese channel tab (ショート) is hidden like its English counterpart.
- The workspace's "Show transcript" lookup now matches localized button labels (Transkript, transcription, 文字起こし, and similar) instead of only the English wording.
- The channel page "Watched N / total" badge could exceed the channel's own video count (for example 596 / 514). YouTube's SPA keeps the previous channel page, header included, hidden in the DOM after navigation (verified live: on a watch page reached from a channel, the hidden `ytd-browse[page-subtype="channels"]`, its header h1, and even the channel's canonical link all remain readable). Channel-page detection therefore kept reporting the last visited channel on watch pages and feeds, and every watched video encountered there, including the entire related sidebar, was credited to that channel's tally. Channel identity is now derived from the URL and scraped only from the visible channel header, with a stale header that names a different handle contributing nothing.
- On a genuine channel page, a tile carrying a different channel's byline (channel home shelves and featured playlists can surface other channels' videos) is still hidden as watched but no longer credited to the page channel's "Watched" count.
- The per-channel "Watched" tally could still absorb other channels' videos on channel-to-channel navigation, which is why the counter jumped when moving between channel pages. Two remaining leaks, both verified live: the SPA keeps other channels' cached pages hidden in the DOM with their byline-less video grids intact, and the tile scanner visits them; and on a channel-to-channel navigation the reused page confirms its new header seconds before the grid restamps, so the previous channel's byline-less cards briefly sit inside the new channel's confirmed page (about 3 seconds in live sampling). Channel attribution of a byline-less card now requires all of: a confirmed page identity (rendered header matching the URL, canonical link for /channel/UC pages), the card living inside that channel's visible page, and the card not being a carry-over (a recycled element still holding the video it had under another page's context attributes nothing until it is restamped with the new channel's video). Hiding of watched videos is unaffected throughout, including while attribution is suspended.
- The "Watched N / total" badge, its insertion point, and the scraped channel video total now wait for the confirmed header, so a mid-navigation or hidden cached header can no longer supply another channel's total or swallow the badge.
- A channel could show another channel's video total in the badge (e.g. Gamers Nexus, 3.2k videos, showing "/ 514" inherited from a previously visited channel). Two causes: earlier versions wrote the previous channel's scraped total into the new channel's record during the same stale-header windows, and the total parser could not read abbreviated counts ("3.2k videos"), so the wrong stored value never self-corrected on the channel's own page. The parser now handles abbreviated counts (3.2k, 1.5m, 3,2 mil, 1,2 Tsd., 1,2 тыс., 1.2万 and similar, with ',' or '.' before a multiplier read as a decimal point), refuses a header row that names a different @handle than the current channel, and, as a side effect of the same fix, Russian and Greek totals parse for the first time (the old word-boundary check never matched after Cyrillic or Greek words).
- Watched database v6: per-channel watched attributions are reset once (inflated tallies cannot be repaired in place), and stored channel totals are reset once, since older data may hold another channel's count. The watched-video set itself and the hidden tallies are untouched, so the migration never un-hides a video. Attributions rebuild from each channel's own pages and future watches; totals re-scrape on the next visit to each channel page, and the badge already falls back to the freshly scraped value, so the denominator reappears immediately.

### Validation

- Live-verified on youtube.com (in Firefox, on the shared content script): the URL flips first, the header confirms roughly 300ms later, and the reused grid keeps the previous channel's cards for about 3 seconds under the new header. The abbreviated parser was verified against the live Gamers Nexus header row ("@GamersNexus•2.63m subscribers•3.2k videos" parses to 3200, skipping the subscriber count).
- New regressions cover the attribution guards (unconfirmed identity attributes nothing, byline-less cards outside the confirmed visible page are ignored, a carried-over card is not credited until it is restamped, foreign-byline tiles are hidden without being attributed), the abbreviated total formats across locales with the subscriber-count trap and foreign-handle rejection, and the v6 migration dropping stale attributions and totals while preserving the watched set and hidden tallies. The Chromium suite passes 96/96 (the Firefox 94 plus the two Chromium MAIN-world bridge regressions).

## 4.8.0 — 2026-07-16

Port of the Firefox 4.8.0 release.

### Added

- Configurable keyboard, auxiliary-mouse, and player-wheel actions shared by YouTube and Twitch, retaining `[`, `]`, and `\` as defaults.
- Named playback profiles with channel rules, quality/caption/compressor preferences, active-profile feedback, and graceful native-quality fallback. On Chromium the profile quality selection runs in the MAIN-world page-quality.js helper (new `ytb-profile-quality` bridge message), since the isolated world cannot reach YouTube's player API.
- A rendered-transcript/chapter workspace and local YouTube subscription collections with JSON/CSV transfer and quota-bounded optional Sync.
- Bounded Twitch player recovery, live-edge/delay controls, configurable seeking, local sidebar favourites/groups/search, and a reversible theater/fullscreen chat overlay.
- Collapsible Twitch sidebar groups: a manager toggle tucks a group's non-favourite members out of the default sidebar view, while search and the group's own view still reveal them.
- The browser-sync status line now appears with the sync control on both settings pages instead of YouTube only.
- Progressive shared settings navigation, search, Basic/Advanced views, persisted collapsible sections, themes, presets, privacy disclosure, redacted diagnostics, recent actions/undo, selective import merge/replace, and automatic pre-reset backups.
- Sorted 500-row manager paging, hidden-video metadata for new entries, and accessibility improvements for popup tabs, labels, focus, forced colours, reduced motion, and helper text.

### Changed

- Twitch card work now uses cached dirty-subtree processing with bounded hydration recovery instead of mutation-triggered or periodic full-page article scans.
- Twitch selectors prefer stable data attributes, URLs, roles, and media state; documented text fallbacks fail closed.
- Shared storage normalization, JSON backup/merge, and browser-sync payloads now preserve the new bounded local models (`ytCollections`, `twitchSidebar`) with quota caps, without adding a host permission or custom backend.

### Fixed

- Release a reused watch heading whose text was last written by the extension for a previous video, so the old video's title can no longer persist under the next video after an end-screen or suggested-video navigation. The native-title repair now records its own write, letting later passes distinguish an unhydrated reused heading from a genuine hydration even when neither video has a DeArrow replacement.
- Remove the extension's own stale heading text node when YouTube's SPA hydration appends the new video's title beside it instead of replacing it, which rendered the previous and current titles together under the player.
- Keep the Twitch sidebar group manager's rename and collapse controls working after a save: handlers now resolve the group by ID at event time and the open manager re-renders on storage updates, so the asynchronous storage echo can no longer orphan the objects behind an open panel's rows.

### Validation

- Ported the dependency-free suites for the shared schema/runtime, YouTube workspace, Twitch experience, settings helpers, and static UI accessibility, plus the regressions for watch-heading reuse, appended-duplicate heading pruning, the chat overlay move/restore lifecycle, chat-batch mutation bounds, and collapsed sidebar groups. The Chromium suite passes 87/87 (the Firefox 85 plus the two Chromium MAIN-world bridge regressions).

## 4.7.2 — 2026-07-15

### Fixed

- Reconcile DeArrow watch-page titles against the route, watch container, and MAIN-world player identity during YouTube SPA navigation so Chromium cannot retain or reapply the previous video's title.
- Recover the new video's native title from verified player data when YouTube reuses the old heading, including videos without a DeArrow replacement.
- Defer watch-title writes while YouTube's route, watch container, and player identities disagree, then reprocess on page-data and lookup completion.

### Validation

- Add two watch-page SPA regressions; the dependency-free suite now contains 37 tests.

## 4.7.1 — 2026-07-14

### Fixed

- Hold startup cards, shelves, and promo renderers behind a layout-preserving pre-paint gate until settings, watched history, and the first classification finish; fail open after three seconds if initialization stalls.
- Classify continuation batches plus relevant progress-width, title, link, badge, and text hydration in the mutation's observer turn.
- Re-evaluate virtualized/recycled renderers when their video URL changes, and never cache incomplete shells before identity, title, or channel metadata arrives.
- Repair managed filter classes stripped by YouTube and release route/settings-scoped reasons immediately when their filter is disabled.
- Keep detached internal card mutations on the incremental path instead of scheduling a redundant full-document pass.
- Hide late promo, news, and Shorts-shelf insertions before their debounced legacy maintenance pass can paint.
- Remove the prior 40-selector relational anti-flash stylesheet and permanent keep markers during same-DOM extension updates.
- Restore DeArrow titles and thumbnails when DeArrow or the YouTube master switch is disabled, and bind originals/replacements to the current video so recycled cards cannot restore or retain another video's metadata.
- Preserve dirty watched-history batches after failed writes while a failed initial read stays read-only.
- Make clear generation-tagged, mutation-barrier protected, and distributed across tabs; current-generation state repairs any older fixed-key write that lands afterward.
- Make watched and channel-hidden Undo operations deterministic across tabs, including against stale whole-shard snapshots.
- Re-read invalidated startup snapshots without consuming the storage-failure budget, retry transient startup failures with backoff, repair stale persisted counts, and prevent delayed loaders from publishing across a local clear.
- Complete the v2-to-v3 migration from the monolithic watched-operation record to sharded records, including records received from an older live tab.
- Keep distributed-clear notifications behind a mutation barrier so synchronous rescans cannot repopulate the history being cleared.
- Invalidate SponsorBlock badge results when categories change, remove badges from recycled cards immediately, and preserve the six-request cap across category generations.
- Report clear failures in the options page while retaining the existing durable history.

### Performance

- Replace the 200 ms whole-document mutation reaction with a synchronous dirty-card pass driven by MutationObserver records.
- Keep high-frequency style/text/thumbnail observation scoped to known cards and comments, and ignore unrelated style/class churn.
- Canonicalize nested YouTube renderers to one outer card and deduplicate every mutation batch.
- Search only newly inserted subtrees for legacy shelf/promo renderers instead of rescanning an existing large grid for every mutation record.
- Replace the 2-second recovery loop and 1.5-second global progress scan with event-driven filtering plus a 10-second safety pass.
- Stop physically moving Polymer grid nodes; CSS display-contents layout reflows rows while filtered nodes remain hidden in place.
- Use a true trailing debounce for unrelated page/player work.
- Persist and drain SponsorBlock/DeArrow card queues with at most six concurrent requests per service, including initial and duplicate cards.
- Batch watched-history writes after a scan goes quiet, with a 10-second maximum wait and a background/page-hide flush.
- Shard watched Undo operations alongside watched IDs so one remove/restore does not rewrite the complete operation history.
- Stop YouTube observers, queues, and recurring timers when a newer content-script instance takes over.

### Validation

- Add 35 dependency-free Node regressions covering a 600-card channel, incremental appends, bounded shelf scanning, hydration, incomplete/recycled renderers, DeArrow identity, filter precedence and route release, redundant-scan suppression, storage sharding/retry and autonomous read recovery, simultaneous tabs, distributed clear/re-entry, loader races and churn, stale-generation repair, metadata repair, load-time/live operation migration, Undo convergence, and Chromium MAIN-world player/idle bridge fallbacks.
