# Texts and languages

Every text that somebody reads in the dashboard, its emails, its errors and the public pages stands in `public/locales/`, in English and in each language of `public/js/languages.js`. No text stands in the code: `npm test -- texts` finds those that do.

Whoever changes an English text changes it in the other languages in the same pull request. The same test fails while a language lacks a text, or has one with other placeholders than the English.

## The files

`public/locales/<namespace>/<language>.json`: flat JSON, sorted by key, texts in [ICU MessageFormat](https://formatjs.github.io/docs/core-concepts/icu-syntax/).

| Namespace | What it has |
|---|---|
| `common` | What every page needs: buttons, words, times, plans, the header and the footer |
| `app` | The dashboard, and the pages in front of it such as the log-in |
| `errors` | The sentences of the server: what the API refuses, what the checks find, and why a string of a file stays out. The API itself speaks English, and `public/js/errors.js` finds the text by its English |
| `site` | The home page, the prices, the terms and the privacy policy, and what stands around the pages of `site/` |
| `pages` | The titles, descriptions, headings and labels of the pages of `site/` |
| `docs`, `formats`, `features`, `compare`, `blog` | What the pages of `site/` say, one text for each paragraph, heading, list item and cell |
| `emails` | Emails, and the page that turns them off |

A key stands in one namespace only, since a page has them all in one object. It begins with the part of the app it is in and says what the text is for: `glossary.empty.title`. Look in `common` first: `do.*` are buttons (`do.save`), `doing.*` the same while they work, `word.*` names of things.

## In the code

```js
import { rich, t } from "../i18n.js";

t("team.owner"); // plain text
t("fill.missing", { n: 12 }); // numbers get their separators by themselves
rich("invite.sent", { name, b: (words) => html`<b>${words}</b>` }); // "Sent to <b>{name}</b>": a text with tags
```

- Ask for a text when it is shown, never while a module loads: there is no language yet. A constant with texts in it takes a getter or becomes a function.
- One sentence is one text. Do not put it together from pieces, and do not add an `s`: the order and the endings differ in every language. A number that changes the words takes `{n, plural, one {# string} other {# strings}}`.
- Dates, numbers, money, lists and names of languages come from `fmtDate`, `fmtNumber`, `formatMoney`, `listOf` and `languageName`, never from a text.
- Code, commands, prompts for agents, the API and its description stay English.
- An apostrophe stands doubled only before a brace: `Project ''{slug}''`. Write `’` in sentences.

## The pages of `site/`

The English of these pages is written in `site/`, not in `public/locales/`. After a change there, `node scripts/site-texts.mjs` makes the English files anew and says how many texts each language lacks. The end of such a key comes from the English text, so a paragraph that changed has a new key and loses its translation, which was made for other words. The other paragraphs keep theirs.

- These texts are Markdown as it stands in `site/`, not ICU MessageFormat: links, `code` and placeholders of the examples stay the way they are. Commands and code blocks are the same in every language and are not in the files.
- A page has the same address in every language, below the tag of the language: `/vi/docs/cli`. A paragraph that has no translation yet shows in English there.
- `node scripts/share-images.mjs vi` draws the images that a chat app shows beside a link.
- The terms and the privacy policy say in every other language that the English text is the one that counts.

## In step with locodeck

These texts are a project on locodeck.app, where translators work on them. [One workflow](../.github/workflows/translations.yml) keeps both the same: each folder here is a namespace there.

- English comes from this repository. When it changes on `main`, it goes to the project, and an English text that was edited there is overwritten.
- Translations come from the project, every weekday in a pull request. One that it lacks is taken from here.
- A translation that changes here on `main`, or in that pull request before it is merged, replaces the one there. If somebody changed it there since the last run, theirs stays and comes back. While that pull request has a commit of somebody, the workflow leaves it as it is.
- A translation of a page that lost its link, its `code` or its shape is not shown: the page has the English there until it is put right (`fits` in `worker/pages/words.ts`). The workflow finds it too, as the tests of the texts run in it.
- Keys come from the English files. Any other key goes to the trash of the project.

## A new language

1. Add a line to `LANGUAGES` in `public/js/languages.js`.
2. Add the language to the project of locodeck, translate it there, and pull the files. `node scripts/site-texts.mjs` puts them in order and says what each lacks. A text that is missing shows in English, but the tests ask for every text of every language in the list, so nothing is forgotten.
3. Draw its share images with `scripts/share-images.mjs`.

## Vietnamese

Short, plain and spoken, as a Vietnamese developer would say it. The reader is "bạn", or is not named at all. A sentence is written anew and not word by word. Only the first word of a label has a capital. No dash between clauses, no ellipsis.

Spelling: xóa, hủy, khóa, thoát.

These words stay English: key, project, push, pull, API key, webhook, token, namespace, tag, file, app, agent, prompt, email, credit, terminal, Docs, and the names of formats and products.

| English | Vietnamese |
|---|---|
| string | chuỗi |
| text (the words of a string) | nội dung |
| source text | nội dung gốc |
| base language | ngôn ngữ gốc |
| translation, to translate | bản dịch, dịch |
| placeholder | biến |
| plural form | dạng số nhiều |
| HTML tag | thẻ HTML |
| glossary, term | thuật ngữ |
| memory | bộ nhớ dịch |
| delivery | phân phối (a delivery: kênh phân phối) |
| publish, ship | phát hành |
| checks | kiểm tra |
| to fix | cần sửa |
| error, warning | lỗi, cảnh báo |
| trash | thùng rác |
| plan (of an account) | gói |
| seat | chỗ |
| AI credits | credit AI |
| word | từ |
| comment | bình luận |
| notification | thông báo |
| member, owner, team | thành viên, chủ project, nhóm |
| invite | lời mời, mời |
| approved | đã duyệt |
| review (a state) | cần duyệt |
| send back | trả lại |
| missing | còn thiếu |
| done | đã xong |
| picture | ảnh |
| account, password | tài khoản, mật khẩu |
| code (to log in) | mã |
| log in, log out, sign up | đăng nhập, đăng xuất, đăng ký |
| connect | kết nối |
| format, version, history | định dạng, phiên bản, lịch sử |
| undo | hoàn tác |
| settings | cài đặt |
| search | tìm |
| "Didn’t save" | Không lưu được |
