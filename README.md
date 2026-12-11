# dv-forms

The Cloudflare Worker behind the three forms on https://digitalvector.com.au (Contact, Join the list, the seller
waitlist). It lives on this `forms-worker` branch so GitHub Pages, which serves `main`, never publishes it.

- Address: `https://forms.teachingtools.dev` (`/contact`, `/list`, `/waitlist`).
- Every post must carry a Cloudflare Turnstile token. The Worker checks it with Cloudflare first; without a valid
  token nothing is emailed or saved.
- Contact messages are emailed to info@digitalvector.com.au through Cloudflare Email Routing. Replying to the email
  answers the sender.
- Join the list adds a row to `newsletter_signups`; the seller waitlist adds a row to `cb_seller_waitlist`
  (Supabase project Drone1). Read them in the Supabase table editor.

Settings, under Workers & Pages > dv-forms > Settings > Variables and Secrets:

| Name | Type | What |
|---|---|---|
| `TURNSTILE_SECRET` | Secret | The Turnstile widget's secret key (Cloudflare > Turnstile > the Digital Vector widget) |
| `SUPABASE_SECRET_KEY` | Secret | Supabase > Project Settings > API Keys: the secret (service role) key |
| `MAIL_FROM` | Text | The sending address; must be on a domain with Email Routing switched on |

The widget's site key (public) is `TS_SITEKEY` in `index.html` on `main`.
