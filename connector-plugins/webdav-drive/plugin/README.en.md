# WebDAV drive

[中文](README.md)

Connect Nutstore, Nextcloud, ownCloud, a NAS or any other WebDAV drive to the Mcode library. Choose the folders you need, and Mcode can search their documents and quote them in answers.

It only reads. It never edits, deletes or uploads anything.

## Connect

### 1. Create an app password

An app password belongs to a single app, and you can delete it in your drive at any time. Do not use your sign-in password.

| Drive     | Where to create it                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Nutstore  | On the website, top right: Account Info › Security › Third-party apps › add an app. Any name works, for example Mcode                   |
| Nextcloud | Your avatar, top right › Settings › Security › Devices & sessions. Enter a name and choose “Create new app password”                    |
| ownCloud  | Your name, top right › Settings › Security. Enter a name under app passwords and create it                                              |
| Others    | Look for “app password” in the settings or help. If there is none, as on many NAS devices, use an account that has read permission only |

On a company drive, an administrator may have turned off WebDAV or app passwords. Ask them to turn it on.

### 2. Sign in

| Drive               | Server address                                           | User name                      |
| ------------------- | -------------------------------------------------------- | ------------------------------ |
| Nutstore            | `https://dav.jianguoyun.com/dav/`                        | The email you sign in with     |
| Nextcloud, ownCloud | Your site's home page, such as `https://pan.example.com` | The user name you sign in with |
| Others              | The full WebDAV address, with port and path if any       | Your user name on the drive    |

- An address without a scheme is treated as `https://`. A NAS on an internal network often has `http://` only, so type that yourself.
- `http://` is not encrypted, and you are asked to confirm before connecting. Use it only on a network you trust.
- If the server uses a certificate issued by your company, add that certificate in Mcode's network settings first.

### 3. Choose folders

Choose the whole drive or some of its top-level folders. For a deeper folder, paste its address:

- a WebDAV address, such as `https://dav.jianguoyun.com/dav/Operations/Weekly/`;
- the address shown when you open that folder on the Nextcloud website.

## Which files are included

| Type                                                                                  | What happens                        |
| ------------------------------------------------------------------------------------- | ----------------------------------- |
| Word (.docx), Excel (.xlsx, .xlsm), PDF, Markdown, web pages, CSV, TSV and plain text | Searchable and quotable             |
| Presentations, old Office files (.doc, .xls, .ppt) and similar                        | Title only, the content is not read |
| Images, audio, video, archives and installers                                         | Skipped                             |
| Hidden files, the `~$` files that Office leaves while editing, recycle bins           | Skipped                             |

A file can be up to 100 MB, or 20 MB for plain-text types.

## Limits

- **Changes are checked every hour.** WebDAV has no change notifications.
- **Nutstore limits requests per half hour**, and each folder takes one. A drive with many folders is listed in several rounds. The plugin waits and continues where it stopped.
- **One source holds up to 10,000 folders, 50,000 documents and 40 levels.** Beyond that only part of it is listed and the source says so. Documents that were not seen are not treated as deleted. Choose subfolders instead.
- **A folder that points back to a parent** (a symbolic link on the server) is listed once, and the source also says it was not listed completely.
- **Downloads that redirect to another site are not followed.** Some gateways, such as Alist with 302 links, send downloads to a different domain, and those files cannot be read. Use the gateway's local proxy option instead.
- Nutstore has no web links to files. Nextcloud and ownCloud do. Drives on an internal network do not show web links.

Verified against a real WsgiDAV server. The specifics of Nutstore and Nextcloud (paging, rate limits, address formats) were verified against a simulated server built from public documentation, not with real accounts. If something does not work, [open an issue](https://github.com/MAXHONG/mcode/issues) with the name and version of your drive, and never include a password.

## Security

- The app password is stored only on this computer, by Mcode, and is only sent to the server you enter. If the server redirects to another site, the password does not go with it.
- Only WebDAV queries and downloads are used. There is no code for editing, uploading or deleting. Most drives do not offer read-only app passwords; use an account with read permission only if that matters to you.
- Logs contain counts, durations and error codes. They never contain file names, addresses or passwords.
- Source code: [connector-plugins/webdav-drive](https://github.com/MAXHONG/mcode/tree/main/connector-plugins/webdav-drive)

## Disconnect

Signing out in Mcode deletes the app password from this computer. To disable it completely, delete the app password in your drive's settings.
