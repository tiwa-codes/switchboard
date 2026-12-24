import { Builder } from "@/components/builder/builder";
import { isDemo } from "@/lib/server/demo";

export const metadata = { title: "IVR builder · Switchboard" };

export default function BuilderPage() {
  return <Builder demo={isDemo()} />;
}
