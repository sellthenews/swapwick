# Xaman review notes

Swapwick does not build `SetRegularKey` or `SignerListSet`.

## Transaction types the app can submit

| Type | When |
| --- | --- |
| `OfferCreate` | Market and limit swaps, one signature |
| `TrustSet` | One-tap trust line before a swap |
| `AMMDeposit` | Add liquidity |
| `AMMWithdraw` | Remove liquidity |
| `OfferCancel` | Cancel an open offer |

Each action is one signature. Swapwick charges nothing. The network fee is shown in Xaman before you sign, and on AMM trades the pool charges its trading fee.

## xApp behavior

- `xAppToken` signs the account in when `accountaccess` is `FULL`. There is no Connect button and no QR.
- The user taps Sign before `openSignRequest`. The app does not poll the payload.
- There is no Close control in the xApp; Xaman's own back gesture leaves the app.
- Links that leave this host use `openBrowser`. Support opens https://x.com/swapwick. Privacy and Terms stay on this site.
