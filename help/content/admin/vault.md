---
title: Keep passwords in the vault
summary: Shared passwords, encrypted in your browser, opened only with a passkey or code and your own vault password.
audience: [director, staff]
order: 85
contexts: [Vault]
related: [Settings]
---

{{ui:Passwords}} is a vault for the parish's log-ins: Wi-Fi, music licenses, publisher portals, the organ builder's website. Everything is encrypted in your browser before it is saved. The server only stores data it cannot read, so nobody with access to the server, and no administrator, can see the passwords.

<!-- more -->

## Who sees it

The top administrator owns the vault. Others see {{ui:Passwords}} in the sidebar only after the owner adds them under {{ui:👥 Access}}. Everyone with access sees all entries.

## Opening the vault for the first time

1. **Second step.** Set up a passkey (Touch ID, Face ID or a security key) with {{ui:Add passkey}}, or a code app with {{ui:Set up code app}}. You then get ten backup codes: print them or keep them safe. Each works once.
2. **Vault password.** Choose a long password you use nowhere else. It never leaves your computer and nobody can reset it for you.
3. **Recovery key.** The vault shows a recovery key once. Print it. With it you can set a new vault password if you forget the old one ({{ui:Forgot the vault password?}}).
4. The owner then gives you the key under {{ui:👥 Access}} ({{ui:Give access}}), or it happens the next time the owner unlocks the vault.

## Every day

Open {{ui:Passwords}}, confirm with {{ui:🔑 Use passkey}} or a code, type your vault password and choose {{ui:Unlock}}.

- {{ui:+ New password}} adds an entry with title, website, user name, password and notes. {{ui:🎲 Generate}} makes a strong password.
- {{ui:🔑 Copy password}} copies a password; the clipboard is cleared after 60 seconds. {{ui:Show}} reveals password and notes.
- {{ui:🔒 Lock}} closes the vault. It also locks after 10 minutes without activity and when you leave the page.

## Security settings

{{ui:🛡 Security}} lists your passkeys and the code app, makes new backup codes and changes your vault password.

## Managing access (owner)

Under {{ui:👥 Access}} the owner adds a person, gives the key to people who have set up their vault password, resets someone who lost both password and recovery key, and removes people. Removing someone stops the server from handing out the encrypted data, but passwords they already saw stay valid: change the important ones afterwards. The key fingerprint lets you compare with the fingerprint the person sees, if you want to be sure.
