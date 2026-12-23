# Phase 3: Pricing and the Plan page by the month or by the year

## Goal

A visitor picks a plan and how to pay on Pricing and lands on the Plan page with both chosen. The Plan page shows what the account pays, switches between the two, and names the right day for each change. It looks like the page the owner approved: the plan buttons, below them Monthly and Yearly with the discount as a chip, the price for the seats the account has, and one button.

## Data

The API of phase 2: `plans[].yearly` (`{ price, seat_price }` or null), `plan.interval`, `subscription.interval`, `subscription.current_period_end` as the paid period's end, `credits.period_end` as the credit month's end, and `interval` in `POST /v1/billing/checkout`.

## Prices

- The list prices shown before an instance sells anything get the same `yearly` member: Plus 7560 and 7560, Pro 24360 and 7560 cents. The fixed discount constant goes.
- A yearly figure is what is paid a year divided by 12, followed by the yearly total: `$6.30`, `a month, $75.60 a year`. A plan without a yearly price shows its monthly one.
- The discount chip is worked out from the prices shown: the smallest discount among the plans sold both ways, in whole percent, and no chip when there is none.

## Pricing

- Monthly and Yearly show whenever a plan has a yearly price, yearly first. Without one there is no switch.
- A plan's link carries the choice: `#/billing?plan=plus&interval=year`, through `#/signup?next=…` for visitors.
- The account's own plan is marked by plan, whatever interval is shown.

## Plan page

- The switch stands under the plan buttons and is absent for Free and for a plan sold one way. It starts at the link's interval, else at the account's own, else at yearly.
- The price is what is paid at once: `$75.60`, `a year for one person`; `$226.80`, `a year with 2 seats`.
- The button: the plan and interval the account is on says until when (`Your plan, renews 22 Dec 2027`), a scheduled change says from when, the same plan the other way offers `Switch to yearly` or `Switch to monthly`, another plan `Switch to Pro`. What happens is asked first, as today: `Charge the card now?` for a change that applies at once, `From 22 December 2027?` for one at the renewal. The rule for which is which is the server's (phase 2).
- Seats show and add at the price of the interval the account pays: `Add 2, $151.20 a year`. The Team page names the same price.
- AI credits keep their own date, the credit month's end.
- A return from Polar is confirmed when the plan, the interval, the subscription or the bought credits change.
- Polar adds `customer_session_token` to the address it returns to. The app drops it from the address bar as soon as it starts, on every page.

## Rules for the look

Material Expressive as built: no borders, no hairlines, the one typeface, short copy, nothing over-explained, and the interface shows the feature. Reuse the existing `group` buttons and the `off` chip of Pricing.

## Checks

- `test/dashboard.test.mjs`: the figures in both modes, the discount, the lists with and without yearly prices, the button for every state (current, scheduled, other interval, set to end, Free), seats by the year, the confirmation of a payment.
- In the browser at 1440, 768 and 375 px, light and dark: Pricing selling and not selling, the Plan page on Free, by the month, by the year, with a scheduled change, set to end. No overflow, focus stays on the pressed switch, the pressed state is announced, and nothing moves by itself under reduced motion.
