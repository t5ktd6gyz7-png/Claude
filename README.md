# Event expenses

Record what everyone spends on an event (a birthday, Christmas Eve) and see the
total, who paid what, and the ticket per person.

- Create an event and send its invite link. People open it, give their name and add expenses. No accounts.
- Ticket per person = total spent ÷ people in the split. Each person can cover several people (a family of four) or none.
- Each expense records who paid and who added it. Tap a person to see only what they paid.
- "To settle up" lists who should pay whom.

**Access:** anyone with an event's link can see and edit that event, and names are
taken on trust. Links are long and random, so they can't be guessed. Lost links
can't be recovered from the app.

## Two ways to run it

- **As a Claude artifact** (`artifact/`): free, no server. Everyone who adds expenses
  needs a Claude account and Editor access, and sees every event in the app. The
  published files are `artifact/*` plus `split.js`, `style.css` and `font.woff2` from `public/`.
- **As a web server** (`server.js`, `public/`): no accounts needed, but it needs
  paid hosting. The rest of this page is about this version.

The two versions keep separate data. Setting an event's number of participants and
ticking who has paid their share are only in the artifact version.

## Run it

Needs Node 22.13 or later. There is nothing to install.

    npm start        # http://localhost:3000
    npm test

| Variable  | Default            |                         |
| --------- | ------------------ | ----------------------- |
| `PORT`    | `3000`             | Port to listen on       |
| `DB_PATH` | `data/expenses.db` | Where the data is saved |

## Put it online with Render

`render.yaml` sets up the service and its disk. In the Render dashboard, choose
New > Blueprint, connect this repository, pick the branch and apply. Later pushes
to that branch deploy automatically. This uses a paid instance, because free
ones can't keep a disk. Don't delete the service or its disk: the expenses are on it.

## Other hosts

Use any host that runs a Dockerfile **and offers a persistent disk**. Mount the
disk at `/data`; without it, all expenses are lost on each redeploy. Run a single
instance, and serve it over HTTPS.

    docker build -t event-expenses .
    docker run -p 3000:3000 -v event-expenses:/data event-expenses

Back up by copying the database while the app is stopped.

# Investment tracker

A separate app in `investments/`, published as a Claude artifact. It records the
amount invested, expenses, interest, dividends, other income, sales and current
values, and shows the net gain, capital gain, ROI and yearly return.

- ROI = (sales + income + value still held − invested − expenses) ÷ (invested + expenses).
- Yearly return is money-weighted (XIRR), shown once there is a year of history.
- Net gain = capital gain (from sales, plus on what is still held) + income − expenses.
  A partial sale uses up the cost in proportion to the value sold, unless its cost is typed in.
- Until a value is entered, an investment counts at what it cost. Values are typed in, not fetched.
- Currencies are never added together or converted.

The published files are everything in `investments/`; it needs the `db`, `user` and
`downloads` capabilities. The maths is in `portfolio.js`, tested by `npm test`. The
data is in the artifact, not in this repository, and anyone the artifact is shared with can read it.
