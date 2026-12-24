---
title: Teams, invites, seats, sign-in and account deletion
description: Invite people with a link, say what each may do and in which languages, and see how seats work. Also sign-in, passwords and deleting your account.
heading: Bring people. Keep the keys.
label: Teams and accounts
summary: Invites, rights, seats, sign-in, passwords.
updated: 2026-12-24
next: /docs/plans-and-limits, /docs/comments, /pricing
---

On the Team page, type someone's email address, choose the projects to share, say what they can do there and send them the link you get. They join with an account that has that address.

## Invite someone

1. Open Team and press Invite. On the hosted instance, this needs a free [seat](#seats).
2. Type the email address, choose the projects, and for each one what the person [can do](#what-members-can-do) and in which languages. Then press Make a link.
3. Press Copy invite link and send it to the person yourself. locodeck sends no email for an invite.

They open the link, sign in or sign up with the invited address, and press Join. The link holds a secret, so nobody gets in by signing up with an address that is not theirs. Without the link, they see the invite in the dashboard and can only decline it.

While an invite waits, you can change its projects and rights, copy its link again or cancel it. Later, you can share more projects with the person, change what they can do, take projects away or remove them from the team, which ends their access to all your projects at once. People in a project's settings does the same for one project.

In a terminal, `locodeck invite ana@example.com --can translate --lang vi` prints such a link for the project of the folder, and `locodeck members` lists [who can do what](/docs/cli#people).

To leave a project, choose Leave project in its settings or Leave in its menu on Projects. Whoever leaves the last project of an owner is off that owner's team.

## What members can do

You choose one of five rights for each person in each project. Each one has everything of those above it:

| In the dashboard | In the API and the CLI | What it adds |
|---|---|---|
| Can view | `view` | Reading everything, exporting files, and [comments](/docs/comments) |
| Can translate | `translate` | Writing and clearing translations, also with AI |
| Can review | `review` | Approving translations and taking that back |
| Can edit | `edit` | Texts of the base language, and adding, renaming, tagging, moving, deleting and restoring keys. The glossary, screenshots, API keys of their own, and approving `locodeck login --project` |
| Can manage | `manage` | Languages, the project's settings, [deliveries](/docs/delivery), sites, webhooks, everyone's API keys, deleting everyone's comments, and emptying the trash |

Can translate, Can review and Can edit can hold for some languages only: somebody who translates Vietnamese then writes nothing in Japanese. Without a choice, they hold for every language, also one you add later. Everyone in the project reads all languages.

Four things stay with the owner:

- renaming the project
- deleting it
- saying who works in it, and what they can do
- paying for it

What someone cannot do is not in their dashboard. The API, the CLI and agents get 403 `forbidden`, and the message names what is missing. A change holds at once.

People who were on a team before version 0.8.0 can manage, as they could until then. Members see your projects in their own list with your name, and the CLI and the MCP server work on them with the member's own login. The names of the other members show, their email addresses do not.

What members write counts against your plan: your words, your AI credits and your API keys. Their [daily changes](/docs/plans-and-limits#rate-limits) are their own.

The bell shows each person the texts that wait for them, by what they can do and in which languages. [Comments](/docs/comments#what-you-hear-of) has everything else it shows.

## Keys and webhooks of someone who left

An API key or a webhook remembers who made it, and one that a member made works only while that member has access to the project. An API key also does no more than its maker can do at the time: when you change someone's right, their keys follow. Whoever made a key can revoke it, whatever their right. A webhook goes on while its maker is in the project.

- When they leave or are removed, their keys get 401 `unauthorized` and nothing is sent to their webhooks. While their seat is suspended, the keys get 403 `seat_suspended`.
- Nothing is deleted. Once they have access again, both work again. The project's settings show who made each one and which are on hold.
- When they delete their account, both stay on hold as made by "Deleted account" until you delete them.
- A webhook belongs to whoever last changed its address. If a member points your webhook at their server, it stops when they leave. Point it somewhere else, and it is yours again.
- A `locodeck login --project` they approved gives no key any more. The same holds once they can no longer edit the project.

What you made as the owner always works. For a build server, make the key yourself.

## Seats

On the hosted instance, each person on your team takes one seat, however many of your projects they work in, and so does each invite that waits. Your own place is free. Plus and Pro sell seats at $9 a person a month, or $75.60 a year on a plan paid by the year. Neither has a seat included, and Free has none for sale.

- Add seats on the Plan page before you invite, or with Add a seat on Team. They are billed at once, for the rest of the period.
- Seats you give up are credited on the next invoice. On a plan paid by the year, that may be its renewal.
- You cannot have fewer seats than people and invites. Remove someone or cancel an invite first.
- Without a free seat, an invite is refused with 402 `plan_limit`.

When you end up with fewer seats than people, because a payment failed, the plan ended or seats were lowered at Polar, whoever joined last loses their seat. They get 403 `seat_suspended` in your projects and see them as paused. Nothing is deleted, and everyone comes back once there is a seat. On Team, Swap with gives the seat to someone else.

A [self-hosted](/docs/self-hosting) instance without billing has no seats to buy and no limit on people.

## Ways to sign in

The log-in page offers what the instance has turned on: a password, a code by email, Google and GitHub. A password has 8 characters or more.

Sign-in in the account menu shows every way into your account. There you connect or disconnect Google and GitHub, and get an email with a link to set or change the password. One way in always stays. Connecting needs a sign-in from the last 15 minutes, so someone who finds an old session cannot add an account of their own.

An account made with a code, Google or GitHub has no password until you set one.

## A code by email

Give your address and type the 6 digits you get. A code works once, for 10 minutes and 5 tries, and only in the browser or terminal that asked for it. The page says the same whether an account has the address or not.

The first code that opens an account made in another way asks: Did you make this account? Signing up with a password does not prove that an address is yours, so someone else may have used it.

- Yes, I did: nothing changes.
- No, lock them out: the password, all sign-ins, personal tokens, connected apps, Google and GitHub are removed from the account. The projects stay. Project API keys keep working, so look through them after that.

## Google and GitHub

locodeck reads your ID, name and email addresses there. It keeps the ID and what it shows you, which is the address at Google and the login at GitHub, and no token of theirs. The address has to be verified there.

If your address has an account already, the two are not joined on their own. Log in to the account once, and Google or GitHub is connected then. An account can have one of each.

## Reset a password

Choose Forgot password? on the log-in page and give your address. The link in the email works once, for an hour. The page says the same whether an account has the address or not.

A new password signs you out everywhere. Personal tokens and other reset links stop working, and connected apps, Google and GitHub have to be connected again. Project API keys keep working.

An instance that sends no email does not offer this. Ask whoever runs it, who can [make a link by hand](/docs/self-hosting#make-a-reset-link-by-hand).

## Delete your account

Choose Delete account in the account menu. It asks for your password, or for a code by email if you have none. Google or GitHub confirm it only where the instance sends no email.

> This happens at once and cannot be undone. The people in your projects lose them too, so take out what anyone still needs first.

These are deleted:

- Every project you own, with its keys, translations, history, screenshots, API keys and webhooks.
- Your team, your invites and your place in other people's projects.
- All sign-ins, tokens, connected apps, and the connections to Google and GitHub.
- Your plan and your AI credits. The subscription ends at once, nothing more is charged and nothing is refunded. If Polar cannot end it at that moment, nothing is deleted and you can try again.

These stay:

- Translations you wrote in other people's projects, and the API keys and webhooks you made there, on hold. They carry a random ID that leads to no name.
- Comments you wrote there, as those of a former member. Delete them first if they should go.
- An invite someone sent to your address, until they cancel it.
- Polar's records of past payments, which it has to keep as the seller. They go without your email and billing address, and without your name unless you gave a tax ID.
- Your deleted ID, for 30 days, so that a payment that arrives late ends at once too.
- Login codes asked for your address, for the rest of their 24 hours.
- The [backups of the database](/docs/support#what-the-backups-can-bring-back), which hold everything as it was for up to 30 days. They are there for a failure of the service.

You can sign up again with the same address. That account starts empty.
