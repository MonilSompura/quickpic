# QuickPic Privacy Policy

Effective date: 2026-10-23

## Who runs QuickPic

QuickPic, a private photo-sharing app for two people, is a personal app built and run
by Monil Sompura. For any privacy question or request, email
**monilsompura31@gmail.com**.

## What we collect

**Your account**
- Your email address and display name.
- Your avatar: an image generated from a seed you pick at sign-up, or, if you sign in
  with Google, the profile photo link from your Google account.
- If you use Google Sign-In, the basic profile Google shares: name, email and photo.
- Your password is handled by Firebase Authentication. The app never stores it.

**What you create and share**
- Photos ("snaps"), stored as a thumbnail and a full-size copy, with their caption,
  filter style, your display name and the time sent.
- Emoji reactions to snaps.
- Love notes, including secrets and locked notes (with their label and unlock date).
- Memories attached to photos, and any quiz you add to one.
- Sweet messages you write for your partner, and which built-in lines you hide.
- Your circle: its name, its 6-character invite code and the two members' account ids.

**Your device**
- Firebase Cloud Messaging (FCM) device tokens, so notifications reach your phone. A
  device's token is removed when you sign out on it.

**Stored only on your phone**
- Small app preferences in local storage, such as which greeting or surprise you saw
  last.
- The home-screen widget cache: the latest snap's thumbnail, sender name, caption and
  reactions, kept in the app's private storage.
- An offline copy of recent app data (Firestore's local cache), and your sign-in session.
- App data is excluded from Android backups.

QuickPic does not use analytics, crash reporting or advertising SDKs, and does not
collect your location or contacts.

## How it's used

Only to run the app: sharing your content with the other member of your circle,
updating your partner's home-screen widget, and sending push notifications about new
snaps, reactions, notes, memories and unlocked notes. There is no advertising, no
profiling, and your data is never sold.

## Who processes it

- **Google Firebase** (Authentication, Cloud Firestore, Cloud Messaging) stores your
  account and content and delivers notifications.
- **Google Sign-In**, if you choose it, verifies your Google account.
- **Cloudflare Workers** runs a small notification relay. The app sends it your Firebase
  sign-in token and the id of the snap, note, memory or reaction. The relay checks the
  token, reads what it needs from Firestore, and sends a notification through Firebase
  Cloud Messaging. A snap notification carries the sender's name and caption; other
  notifications carry a short title such as who sent it. The relay never reads the
  words of a love note, and does not store message content. It remembers each event id for about 60
  seconds to avoid duplicate alerts, and keeps a short request log (outcome and a
  shortened account id, never tokens or emails) in Cloudflare's logs.

## Who can see your content

Only the other member of your circle. This is enforced by Firestore security rules on
the server, not just by the app:
- A circle holds at most two people, and only its members can read its snaps,
  reactions, notes and memories.
- A locked note's words are not released to your partner until its unlock time.
- Sweet messages are readable only by their author and recipient.
- Your profile document is readable only by you.

As the operator, Monil has administrator access to the Firebase project. It is used only
to keep the app running and to handle your requests.

## Permissions

The app declares:
- **Camera**, to take snaps.
- **Notifications** (Android 13+), to alert you to new snaps and messages.
- **Internet** and **network state**, to sync with Firebase.

The Firebase Cloud Messaging library also adds its standard permissions for receiving
pushes: wake lock, receive messages, run after reboot, foreground service and read
Google services configuration.

There is no storage or media-read permission. A photo is saved to your gallery
(Pictures/QuickPic) only when you tap Save.

## Security

All traffic uses HTTPS (cleartext traffic is disabled in the app). Firebase encrypts
stored data at rest. Content is not end-to-end encrypted.

## How long it's kept

- **Snaps:** each circle keeps only its 30 most recent snaps. When a new one is sent,
  older ones are deleted automatically, with their full-size image and reactions.
- **Notes, memories and sweet messages:** kept until their author deletes them.
- **Account, profile and circle:** kept until you ask for deletion.

In the app you can delete snaps in your circle, and notes, memories and sweet messages
you wrote.

## Deleting your account and data

Email **monilsompura31@gmail.com** from your account's email address and ask for your
account to be deleted. Your account and all your data will be deleted within 30 days.

Data on your phone (widget cache, local preferences and offline cache) is cleared when
you uninstall the app.

## Children

QuickPic is not directed at children under 13 (or under 16 in the EEA), and does not
knowingly collect their data. If you believe a child has used it, email us and the
account will be deleted.

## Changes

This policy may change. The updated version will be posted here with a new effective
date.
