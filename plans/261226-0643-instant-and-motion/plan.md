# Every press answers at once, and pages move into each other

Status: approved by the owner and merged with [#100](https://github.com/dan-tech-academy/locodeck/pull/100) on 2026-12-27, released as 0.16.0. Issue: [#90](https://github.com/dan-tech-academy/locodeck/issues/90). What the owner saw and chose: [preview](../reports/261226-0612-advise-motion-preview.html), at its middle strength.

## Outcome

The dashboard and the public pages of locodeck answer at once and move without a break. The waiting goes first, then comes the motion, since motion over a wait is only a prettier wait.

## Done means

Measured with 200 ms added to every call of the API and a project of 150 strings.

| | What | Before | After |
|---|---|---|---|
| 1 | A page of the dashboard that was open before shows its content within 100 ms, without placeholders, and what changed meanwhile comes in where it stands | 215 to 530 ms | 15 to 32 ms |
| 2 | A page that was not open yet is read ahead when the pointer rests on its link or a finger touches it. While its data is not there the page before stays; at no moment is there nothing | placeholders | no empty frame on 13 pages |
| 3 | Saving, approving, switching, renaming, adding and deleting change the page within 50 ms, and one can type on at once | 259 ms | 3 to 30 ms |
| 4 | When a save fails or there is no network, the text that was typed is still there, its line is marked, and a button saves it again | | also after the page was left or loaded anew |
| 5 | Dialogs, menus, messages and lines come and go with motion, which never holds up a press or a key | | tested |
| 6 | No task longer than 50 ms while Strings opens | 67 ms | none |
| 7 | The public pages follow each other without a white flash, and can be read without JavaScript | | none empty of 615 frames, the same words on 9 pages |
| 8 | Whoever asks for reduced motion sees none | | nothing moves |
| 9 | All tests pass, old and new, and a pull request with videos of before and after waits for the owner | 1,594 pass | 1,746 pass |

Out of scope: layout, colours and copy as they are; working offline; several people on one text at the same time; merging, deploying and raising the version.

## Decisions

- No new library and no build step. Nothing draws a border or a line.
- Paying, inviting, deleting a project or an account, and AI translation wait for the server as before. Their button shows that it works, and nothing says that it is done before it is.
- A string that is deleted goes at once and asks nothing. Its message has Undo, and it stays in the trash for 30 days as before.
- Reduced motion takes the motion away and leaves the instant answers.
- The browser's view transitions are not used inside the app. While one runs, no press reaches the page: tested in Chromium, a click on a button landed on `<html>`, with `pointer-events: none` on the transition as well. The page that is left goes over the next one instead, which works from its first moment.
- What was read is kept in memory only, never on the disk, and goes with the account.

## How it is built

- `public/js/store.js` keeps the API's answers by path. `read(path)` answers with what is kept, or asks. `follow(path, draw)` is for a part of a page that is read after it: it draws what is kept at once and again when the server says something else. `patch(path, change)` puts a change into what is kept. A write of the app marks what it can have changed as out of date (`api.js` tells it).
- A view says with `export const needs = ({ params, query }) => [paths]` what it is drawn from (or a promise of it). `app.js` reads that before it shows the page and while a pointer rests on the link, draws the page in one go, and asks again behind it. When something is different, `ctx.renew()` takes it in where the view has one, and otherwise the page is drawn again in place, in one go and without its entrances, as soon as nobody types, chooses or waits there. `drawFrom(paths)` and `isNews()` in the store tell the two apart: they compare what the page was drawn from with what the server says now, so a page that was opened while a change was on its way takes it back when that is refused. `[data-mine]` marks what drawing again may not take, such as a form that is open or a secret that shows once.
- A page whose code and data are here opens without asking which version of locodeck is live (`js/version.js`). The answers to what is asked behind it say so, and the next change of page loads the tab anew, never while a change is still to be sent.
- `public/js/writes.js`: `send(key, work)` sends behind what is on show, one after the other for the same `key`. `live({ value, show, save, failed })` is a value that somebody switches, chooses or names. The tab asks before it closes while something is on its way.
- `public/js/texts.js` holds each text that somebody typed until the server has it, with the reason when it was refused, also over a change of page and over loading the tab anew. What is sent without a press, because the network is back or the page is left, is sent only for whoever typed it and only when the string still has the text that it was typed over. The same for every text of a cell in which one was refused before, whatever is pressed for it, for one that follows a text that did not arrive, and for one whose page heard of another text while somebody typed, drawn or not (`looks`). A text that went out and was not answered can be there all the same (`sent`), so it is no other one. When the text before it is put back meanwhile, that is written only if the look finds the one that was given up (`isPutBack`). An open cell shows the other text as soon as nothing is typed in it. What the machine or the memory wrote into a gap counts as nobody's text until somebody approved it. The form of a string holds the source text that it shows, and stores another one under the same rule. A text that is typed for the first time and stored by leaving its cell goes at once, as before. Between that look and the write somebody else can still store a text: closing the gap needs a write with a condition in the API.
- `public/js/strings.js` holds what the server calls each string, by its id. A page shows a new key before the server has said yes to it, so every write asks there for the name when it is sent.
- `public/js/ui/motion.js` is all motion that JavaScript starts: `enter`, `enterAll`, `pop`, `shake`, `leave`, `partWith`, `flip`, `settle`, `unfold`. The document is always at once as it will be; what goes is a picture that nobody can press, in a layer of its own. How long things take is `--t-out`, `--t-in`, `--t-move` and `--t-page` in `css/tokens.css`, all made from the one number `--pace`.
- Two elements with the same `data-same` on two pages are the same thing: it opens out of where it stood.

## Phases

| | What | State |
|---|---|---|
| 1 | Groundwork: store, writes, motion, the way from page to page, dialogs, menus, messages | done |
| 2 | Strings: saving, approving, deleting, tags, comments, long lists | done |
| 3 | Overview, projects, settings, team, notifications | done |
| 4 | Glossary, memory, checks, files, delivery, connect, plan | done |
| 5 | Public pages | done |
| 6 | Measuring, review by somebody who did not write it, videos, pull request | done |
