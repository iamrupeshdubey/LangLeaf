# Privacy Policy — LangLeaf

LangLeaf translates web pages directly on your device.

## What LangLeaf does NOT collect

- No page text, URLs, or browsing history are sent to any server.
- No personal information, accounts, cookies, or telemetry are collected.
- No data is sold or shared with third parties.

## Local storage

LangLeaf stores two things locally in your browser:

- **Preferences** (`chrome.storage.local`): your auto-translate toggle, skipped domains, and optional preferred source language.
- **Language packs & registry cache** (`IndexedDB`): compressed translation model files and Mozilla's model list so pages translate offline. You can delete individual languages or clear all saved packs anytime from the popup.

## Network requests

The only outbound network requests LangLeaf makes are to Mozilla's public Google Cloud Storage bucket (`https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data`) to fetch the list of available languages (`models.json`) and download the language pack files you need. Only static binary model data is downloaded—no remote code is executed.

## Contact

If you have questions or spot a privacy issue, open an issue on the [LangLeaf GitHub repository](https://github.com/iamrupeshdubey/LangLeaf/issues).
