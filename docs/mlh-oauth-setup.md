# MLH sync setup

With this on, hackers connect their MLH account to register. HackKit then keeps
their profile, registration and check-in matched with MLH.

It's off until you set `MLH_EVENT_ID`, so you can do the steps below first.

You need:

-   An MLH admin, to create the OAuth app
-   Access to your Clerk Dashboard
-   An event on MLH, and an organizer who runs it there

## 1. Add MLH to Clerk

1. In the Clerk Dashboard, open **SSO connections**. Choose **Add connection**,
   **For all users**, then **Custom provider**.
2. Set the name to `MLH` and the key to `mymlh`. The key can't be changed later,
   and HackKit looks for exactly this one.
3. Choose **Manual configuration**, not the discovery endpoint. Discovery needs
   the `openid` scope, which HackKit can't use (see step 2).

    | Field         | Value                                 |
    | ------------- | ------------------------------------- |
    | Authorize URL | `https://www.mlh.com/oauth/authorize` |
    | Token URL     | `https://api.mlh.com/v4/oauth/token`  |
    | User info URL | `https://api.mlh.com/v4/users/me`     |

4. Clerk asks for a client ID and secret. Enter placeholders for now.
5. Copy the **Authorized redirect URL** that Clerk shows you.

## 2. Create the MLH OAuth app

Create an admin-owned, confidential app that uses the authorization code grant.
Paste in the redirect URL from Clerk. Use one app per HackKit site, so sites
never share a secret.

Give the app all of these scopes:

```
public offline_access
user:read:profile user:read:email user:read:phone user:read:birthday
user:read:demographics user:read:education user:read:event_preferences
user:read:social_profiles
user:write:profile user:write:demographics user:write:event_preferences
participant:read:event participant:write:participation
organizer:read:participation organizer:write:participation
```

**Don't add `openid`.** MLH limits apps that have it to basic profile details, so
the sync won't work.

Hackers see the two `organizer` scopes on MLH's consent screen too, as optional
and unticked. Accepting them gives a hacker no extra access, because MLH also
checks that the person runs the event.

## 3. Finish the Clerk connection

1. Replace the placeholders with the app's client ID and secret.
2. Set the connection's scopes to the list above **without the two `organizer`
   scopes**. HackKit asks for those only when someone becomes the syncing
   organizer.
3. Under **Attribute mapping**, set:

    | Clerk field            | MLH value      |
    | ---------------------- | -------------- |
    | User ID                | `id`           |
    | Email address          | `email`        |
    | First name             | `first_name`   |
    | Last name              | `last_name`    |
    | Email address verified | Leave it empty |

    **Don't map "Email address verified" or give it a default of `true`.** MLH
    doesn't say whether an email is verified. If Clerk assumes it is, someone
    could use an MLH account to get into another person's HackKit account.

4. Turn on **Enable connection**.

## 4. Check the event on MLH

-   Registration is hosted on MLH, in open mode, not approval mode.
-   There are no required registration questions. HackKit can't answer them, so
    MLH would refuse every registration.
-   The event's series allows organizers to check people in. If the series has set
    check-in hours, MLH refuses check-ins outside them. HackKit saves those and
    tries again every 30 minutes while `/admin/mlh` is open.
-   The syncing organizer runs this event on MLH and can use its organizer
    platform.

## 5. Update the database

Back up the database, then run:

```sh
pnpm migrations:apply
```

This adds one table, `mlh_links`. Do this before you deploy the new code.

## 6. Turn it on

Set these where HackKit runs, then deploy:

| Variable       | Value                                                          |
| -------------- | -------------------------------------------------------------- |
| `MLH_EVENT_ID` | The event's ID on MLH (a UUID)                                 |
| `MLH_API_URL`  | Leave it out, unless you're testing against another MLH server |

To turn the sync off, remove `MLH_EVENT_ID` and deploy again.

## 7. Choose the syncing organizer

HackKit sends check-ins and reads the attendee list as one organizer. That person
needs a HackKit account with the "Manage registration" permission.

1. They open `/admin/mlh` and choose **Use my MLH account**.
2. If HackKit asks them to connect MLH, they connect and **accept both organizer
   permissions** on MLH's screen.
3. They choose **Use my MLH account** again.

Until this is done, HackKit still saves check-ins, but they don't reach MLH.

Keep `/admin/mlh` open during the event. It refreshes every 30 seconds, picks up
changes made on MLH, and retries registrations and check-ins that didn't go
through. Nothing else does that in the background.

## If something goes wrong

| What you see                                    | What to do                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| MLH won't let a hacker authorize                | They need to add their birthday, demographics and education to their MLH profile first       |
| "Reconnect MLH" next to a hacker's name         | They open `/dash` and connect again                                                          |
| "The syncing organizer needs to reconnect MLH." | Repeat step 7                                                                                |
| People listed under "Registered on MLH only"    | They registered on MLH but not here. Ask them to register in HackKit too                     |
| Every registration is refused                   | Check the event settings in step 4, especially required questions                            |
| A hacker has to choose a level of study again   | Their saved answer, such as "Freshman", is no longer an option. They pick one when they save |
