# Terms of use — DRAFT OUTLINE, NOT PUBLISHED

This is the outline from the redesign prototype. It is **not legal text** and is deliberately **not served** by the
app: there is no `public/terms.html`, and the app shows no Terms link while `TERMS_URL` in `public/app.js` is empty.

To publish: write the final text (have it checked), fill in the operator details, save it as `public/terms.html`
(copy the layout of `public/about.html`), then set `TERMS_URL = 'terms.html'` in `public/app.js`. That turns on the
Terms link in the sidebar footer and in the sign-in dialog (`#terms-link`, `#signin-terms`), and the Worker serves the
page like the other static files.

## The service
Desq is a free study tool, provided as it is, without a guarantee of availability. Gradings are produced by an AI
model and can be wrong; they are not official exam results.

## Your content
What you write stays yours. You give Desq only the permission it needs to store, check, grade and sync it for you.

## Fair use
Free and guest gradings are limited per day. Do not use the service to overload it or to reach other people's
notebooks.

## Accounts
You sign in with Google. You can delete your tasks at any time and ask for your notebook to be removed.

## Operator
[COMPANY NAME, BUSINESS ID, CONTACT EMAIL] — to be supplied by the owner.
