<?php
/**
 * privacy.php — öffentliche Datenschutzerklärung (04.10.2026). Google verlangt sie für die Prüfung von
 * „Sign in with Google“ mit dem Recht gmail.send (api/google-signin.php, api/user-gmail.php).
 */
require_once __DIR__ . '/api/env-loader.php';
$c = church_identity();
$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$contact = $_ENV['APP_CONTACT_EMAIL'] ?? '';
header('Content-Type: text/html; charset=UTF-8');
?><!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy Policy · OLQA Music</title>
<style>
  body { font: 16px/1.6 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #1f2937; background: #f8fafc; margin: 0; }
  main { max-width: 760px; margin: 0 auto; padding: 40px 16px 60px; }
  h1 { font-size: 1.7rem; margin: 0 0 4px; } h2 { font-size: 1.15rem; margin: 28px 0 6px; } h3 { font-size: 1rem; margin: 18px 0 4px; }
  .muted { color: #64748b; font-size: .9rem; } a { color: #1d4ed8; }
  ul { padding-left: 20px; }
</style>
</head>
<body>
<main>
  <h1>Privacy Policy</h1>
  <p class="muted">OLQA Music — the music ministry app of <?= $e($c['full']) ?> (<a href="/about.php"><?= $e(parse_url($c['url'], PHP_URL_HOST)) ?></a>) · last updated October 13, 2026</p>

  <p>OLQA Music is used by the music ministry of <?= $e($c['full']) ?> to plan services, schedule musicians and choir
  members, share sheet music and send emails to the people involved. Only people who have been given an account by
  the music director can sign in.</p>

  <h2>Information we store</h2>
  <ul>
    <li>Your name, email address, phone number, address and birthday as entered by you or the music office.</li>
    <li>Your roles and assignments (e.g. cantor, organist, choir), availability and absences.</li>
    <li>Records needed for payroll and reimbursements, where they apply to you.</li>
  </ul>

  <h2>Google user data</h2>
  <p>OLQA Music offers “Sign in with Google” and, if you allow it, sending email from your own Gmail address.
  This section describes exactly which Google user data the app accesses and how it is used, stored, shared,
  protected, retained and deleted.</p>

  <h3>Data accessed</h3>
  <ul>
    <li><strong>Basic profile</strong> (scopes <code>openid</code>, <code>email</code>, <code>profile</code>): your Google
      account ID, email address and name. Google also offers your profile picture; the app does not use or store it.</li>
    <li><strong>Send email on your behalf</strong> (scope <code>https://www.googleapis.com/auth/gmail.send</code>): the
      permission to send messages from your Gmail address. With this scope the app <strong>cannot read</strong>, search,
      list, change or delete any of your emails, and it has no access to your contacts, calendar, Drive or any other
      Google data.</li>
    <li><strong>OAuth tokens</strong> issued by Google for these permissions (a refresh token and a short-lived access
      token).</li>
  </ul>

  <h3>How the data is used</h3>
  <ul>
    <li>Your Google email address is used <strong>only to match you to your existing account</strong> and sign you in.
      Accounts whose Google address is not registered in the app are not let in, and no account is created
      automatically. Your name is used only to show who is signed in.</li>
    <li>The <code>gmail.send</code> permission is used <strong>only when you yourself click “Send”</strong> on an email
      in the app — for example a request to a cantor or a message to the choir. The app then sends exactly that
      message, with the recipients, subject and text you wrote, through the Gmail API from your address; it appears
      in your Gmail “Sent” folder. The app never sends email with your account automatically, in the background or
      on behalf of another user.</li>
    <li>Google user data is not used for advertising, profiling, analytics or any purpose other than the two
      functions above, and it is <strong>not used to develop, improve or train generalized or non-personalized AI or
      machine-learning models</strong>.</li>
  </ul>

  <h3>Sharing</h3>
  <p>Google user data is <strong>not sold, shared with, or transferred to any third party</strong>. It is processed
  only on our own server and sent only to Google itself (to sign you in and to deliver the emails you send). No
  person other than you can use your Gmail permission. Staff of the music office do not look at your tokens.</p>

  <h3>Storage and protection</h3>
  <ul>
    <li>The refresh token is encrypted with AES-256-GCM before it is stored in our database; the encryption key is
      kept outside the database and outside the web folder.</li>
    <li>The access token (valid for about one hour) is kept only on our server and is never shown to users or sent
      anywhere except to Google.</li>
    <li>The text of emails you send is passed to Gmail at the moment of sending and is not stored by the app. A
      technical log keeps only the date, sender, recipients and subject, to diagnose delivery problems.</li>
    <li>All connections, to the app and to Google, use HTTPS/TLS.</li>
  </ul>

  <h3>Retention and deletion</h3>
  <ul>
    <li>Your Google email address and name stay with your account for as long as you have one.</li>
    <li>The tokens are kept until you disconnect Google. You can do this at any time in the app under
      Dashboard → Edit Profile → “Disconnect”, or in your Google account at
      <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>. When you disconnect in
      the app, the permission is revoked at Google and the stored tokens are deleted immediately.</li>
    <li>When your account is removed, all Google user data stored for it is deleted. To request deletion, write to the
      contact address below.</li>
  </ul>

  <h3>Limited Use</h3>
  <p>OLQA Music’s use and transfer of information received from Google APIs to any other app will adhere to the
  <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
  including the Limited Use requirements.</p>

  <h2>AI assistant</h2>
  <p>Some functions of the app use a large language model (Claude by Anthropic, reached either through the parish's
  own Anthropic account or through Amazon Bedrock). This happens only when a user starts such a function: the in-app
  assistant, suggestions for repertoire, organ music or hymn tunes, the analysis of uploaded scores, help with
  drafting an email or a worship-aid text. What is sent is the text of that request and the data it needs, which can
  include names of services, works, choirs and, for the assistant, names and roles of people in the app. The provider
  processes the request and returns an answer; under its API terms it does not use the content to train its models.
  Google user data (see above) is never sent to the AI provider. The app keeps a log of each call with the user,
  the function, the model and the token counts, for cost control, but not the text of the request.</p>

  <h2>How we protect your data</h2>
  <ul>
    <li><strong>Encryption in transit:</strong> the app is only reachable over HTTPS (TLS, with HSTS). Connections to
      Google’s servers also use TLS.</li>
    <li><strong>Encryption at rest:</strong> the Google refresh token that allows sending is encrypted with AES-256-GCM
      before it is stored; the key is kept outside the database. The short-lived access token (valid for about one hour)
      is kept only on our server and is never shown to other users or sent anywhere except to Google.</li>
    <li><strong>Passwords</strong> are never stored in readable form, only as Argon2id hashes. Repeated failed sign-ins
      are rate-limited.</li>
    <li><strong>Sessions</strong> use cookies marked HttpOnly, Secure and SameSite.</li>
    <li><strong>Access control:</strong> only people with an account can sign in, and each user sees only what their
      role allows. Your Google permission is used only for emails you send yourself; no other user can send with it.</li>
    <li><strong>Server:</strong> the database is not reachable from the internet, credentials are kept outside the
      web folder, and backups are stored on a separate server.</li>
    <li><strong>Revocation:</strong> when you disconnect Google, the app revokes the permission at Google and deletes
      the stored tokens.</li>
  </ul>

  <h2>Sharing</h2>
  <p>We do not sell or share your information with third parties for advertising or any other purpose. Data is
  processed only to run the music ministry and is hosted on our own server.</p>

  <h2>Deleting your data</h2>
  <p>Ask the music director to remove your account. Disconnecting Google removes the stored sending permission
  immediately.</p>

  <h2>Contact</h2>
  <p><?= $e($c['full']) ?> · Music Office · <a href="mailto:<?= $e($contact) ?>"><?= $e($contact) ?></a></p>
</main>
</body>
</html>
