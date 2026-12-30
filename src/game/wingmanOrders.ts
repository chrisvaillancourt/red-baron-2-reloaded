/** The player's orders to his wingmen: the orders card, the order each last had, and their answer. */
import type { WingmanCommand } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import type { Hud } from '../ui/hud/types';
import type { EdgeAction } from './input';

const ORDERS: { readonly [A in EdgeAction]?: { command: WingmanCommand; label: string; answer: string } } = {
  wingmenAttack: { command: 'attack-my-target', label: 'Attack', answer: 'Attacking your target!' },
  wingmenEngage: { command: 'engage-at-will', label: 'Engage', answer: 'Engaging at will.' },
  wingmenFormUp: { command: 'form-up', label: 'Form up', answer: 'Forming up on you.' },
  wingmenCover: { command: 'cover-me', label: 'Cover', answer: 'Covering you.' },
  wingmenHome: { command: 'return-home', label: 'Home', answer: 'Returning to the aerodrome.' },
};

export interface OrdersHost {
  hud(): Pick<Hud, 'showMessage' | 'showWingmanMenu'>;
  hasPlayer(): boolean;
  /** Wingmen who can still take an order. */
  wingmen(): readonly AircraftEntity[];
  /** The enemy the player has selected. */
  target(): number | undefined;
  send(command: WingmanCommand, target?: number): void;
  radio(from: string, text: string): void;
}

export class WingmanOrders {
  /** The last order given to each wingman, as the HUD shows it. */
  readonly given = new Map<number, string>();
  private open = false;

  constructor(private readonly host: OrdersHost) {}

  /** Carry out a command if it is about orders. */
  command(c: EdgeAction): boolean {
    if (c === 'wingmenMenu') {
      this.showCard(!this.open);
      return true;
    }
    const order = ORDERS[c];
    if (!order) return false;
    this.give(order);
    return true;
  }

  closeCard(): void {
    this.showCard(false);
  }

  private showCard(open: boolean): void {
    this.open = open;
    this.host.hud().showWingmanMenu(open);
  }

  private give({ command, label, answer }: { command: WingmanCommand; label: string; answer: string }): void {
    const { host } = this;
    if (!host.hasPlayer()) return;
    const mates = host.wingmen();
    if (mates.length === 0) {
      host.hud().showMessage('You have no wingmen with you.');
      return;
    }
    const target = command === 'attack-my-target' ? host.target() : undefined;
    if (command === 'attack-my-target' && target === undefined) {
      host.hud().showMessage('Select a target first (T).');
      return;
    }
    host.send(command, target);
    for (const m of mates) this.given.set(m.id, label);
    if (this.open) this.closeCard();
    host.radio(mates[0].callsign, answer);
  }
}
