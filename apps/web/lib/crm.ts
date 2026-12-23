import { demoLookup, demoRecords } from "@switchboard/engine";

/**
 * The demo's customer records. Real deployments swap this for their own CRM;
 * everything else only sees the LookupFn shape.
 */
export const lookup = demoLookup;

export type Verification = "verified" | "phone_match" | "unknown";

/**
 * What the agent's screen shows when a call arrives.
 *
 * A caller ID can be spoofed, so a match on the phone number alone is shown
 * as unverified. The call counts as verified only when the caller proved
 * something the number cannot: here, a meter number keyed in the IVR that
 * belongs to the same customer.
 */
export function screenPop(caller: string, vars: Record<string, string>): Record<string, string> {
  const customer = demoRecords.customers[caller];
  const meter = vars.meterNumber ? demoRecords.meters[vars.meterNumber] : undefined;
  const verification: Verification = meter && meter.owner === caller ? "verified" : customer ? "phone_match" : "unknown";
  const pop: Record<string, string> = { verification };
  if (customer) {
    pop.customerName = customer.name ?? "";
    pop.plan = customer.plan ?? "";
  }
  const meterNumber = vars.meterNumber ?? customer?.meterNumber;
  if (meterNumber) pop.meterNumber = meterNumber;
  const units = (meterNumber && demoRecords.meters[meterNumber]?.units) || undefined;
  if (units) pop.units = units;
  return pop;
}
