# Kiwi Finance Tracker

Kiwi is a local-first personal finance tracker for **Android** and **iOS**. It records purchases from supported payment notifications and Shortcuts, categorizes spending, scans fiscal receipts, imports bank statements, and shows where your money went. The interface is available in English, Romanian, and Russian, with light, OLED black, and system themes.

## Install or update (Android)

Kiwi requires **Android 12 or later**. Download `Kiwi-Finance.apk` from the [latest GitHub release](https://github.com/Lesafijndt/Kiwi-finance-tracker/releases/latest). Android may ask you to allow the app you used to open the APK to install it.

In Kiwi, go to **Tools → App updates** to check for a new version. Kiwi downloads and verifies the APK, then Android asks you to confirm installation. If the in-app download fails, install the official APK over your existing copy of Kiwi to keep your data.

## Install on iOS (Dual Edition — 9.2.0)

Both iOS editions support **100% bit-for-bit compatible encrypted `KIWI-BACKUP-1` (`.kiwi`) backups** with Android.

- **Option 1 — Zero-Install Offline Web App (PWA, no computer needed):**
  Open **[https://lesafijndt.github.io/Kiwi-finance-tracker/](https://lesafijndt.github.io/Kiwi-finance-tracker/)** in Safari on iPhone or iPad, tap **Share → Add to Home Screen**, and run Kiwi completely offline with Apple Pay & Bank SMS Shortcuts support.
- **Option 2 — Native SwiftUI App + Home Screen Widget (`.ipa`, iOS 16+):**
  - **AltStore / SideStore source URL:** `https://lesafijndt.github.io/Kiwi-finance-tracker/altstore-source.json`
  - **Direct `.ipa` download (Sideloadly / SideStore / AltStore):** [Kiwi Finance 9.2.0 iOS Release (`ios-v9.2.0`)](https://github.com/Lesafijndt/Kiwi-finance-tracker/releases/tag/ios-v9.2.0)

## What Kiwi can do

- **Track purchases automatically.** On Android, enable notification access to capture payments from Google Wallet and supported banking apps (including labelled FX & fee alerts and 3-minute Wallet + Bank merging). On iOS, connect Apple Pay and Bank SMS via Apple Shortcuts. Kiwi uses merchant names, bank category codes, and available receipt details to categorize spending. You can correct a category, save a rule for future purchases, or split a purchase across categories.
- **Import older transactions.** Preview and reconcile bank statements locally in **PDF**, CSV, TSV, XLSX, OFX, QFX, or QIF format before adding them to your history.
- **Scan receipts & track item prices.** Photograph a receipt or scan a Moldovan SFS fiscal QR code to retrieve item names, quantities, and prices, and track price dynamics across scanned receipts.
- **Plan and review spending.** Set monthly and category budgets, track bills with Subscription Radar, and explore spending in a list or chart. View totals in MDL, EUR, USD, RON, or GBP while keeping the original transaction amounts.
- **Back up and export your ledger.** Use optional Google sign-in for cloud backup (Android), create a cross-platform encrypted `.kiwi` backup file, or export transactions to CSV.

## Data and limits

Automatic capture depends on the notifications or Shortcuts your payment apps send and your OS makes available. Use statement import to fill gaps in your history. Purchases with unclear categories still count toward spending and appear under **Other**.

Receipt item details are included in backups. Photos stay on the device by default, with an option to back up compact copies. For a supported fiscal QR code, Kiwi requests the electronic receipt from the State Tax Service.

## Feedback

Report bugs or suggest improvements in [GitHub Issues](https://github.com/Lesafijndt/Kiwi-finance-tracker/issues). Include your Kiwi version, OS version, and steps to reproduce the issue. Remove personal and payment details from screenshots before posting.