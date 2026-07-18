// Anchor migrations placeholder. ProofBook markets are created with
// `npm run create:market`, not at deploy time, so this is intentionally empty.
import * as anchor from "@coral-xyz/anchor";

module.exports = async function (provider: anchor.AnchorProvider) {
  anchor.setProvider(provider);
};
