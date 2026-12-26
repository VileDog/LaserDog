// "Buy me a coffee", beside the Discord button at the right end of the top toolbar row: an optional tip that helps
// support LaserDog development (the user, 2026-12-17). Opens the page in the browser.
import { t } from "../lib/i18n";
import { openCoffee } from "../lib/actions/help";
// Buy Me a Coffee's cup, for linking to the page as they intend
import cup from "../assets/coffee-cup.png";

export function CoffeeButton() {
  return (
    <button className="coffee-btn" aria-label={t("Buy me a coffee")} title={t("Support LaserDog development on Buy Me a Coffee (optional)")} onClick={() => void openCoffee()}>
      <img src={cup} width={26} height={26} alt="" aria-hidden="true" />
    </button>
  );
}
