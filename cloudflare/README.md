# TV Land vision Worker

Connect the existing `tvlandscanner` Cloudflare Worker to this repository's `main` branch with root directory `cloudflare`, no build command, and deploy command `npx wrangler deploy`.

The Wrangler config preserves dashboard variables and binds Workers AI as `AI`. Keep the existing runtime secret `scan_access_key` (or `SCAN_ACCESS_KEY`) private; it must be at least 24 characters. Do not put secrets in Git or build logs. On the free Workers plan, AI calls are limited by the free allowance. Do not upgrade without approval.

A GET to the Worker root should return `{"ready":true,"authorized":false}` without a scanner key. Actual recognition requires a private key and the TV Land app origin. The Worker accepts a bounded JPEG and refuses unauthorized calls.

After deployment, open the TV Land camera and select Connect AI. Enter your private scanner key on that device; cropped steady covers are sent to Cloudflare for identification and checked against TMDB. No raw covers are stored by TV Land. Barcode and learned artwork remain local. Confirm matches before saving. Tested with mocked responses; real cover performance must be tested on the device.
