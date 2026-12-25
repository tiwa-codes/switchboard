import { Wallboard } from "@/components/wallboard/wallboard";

export const metadata = { title: "Live floor · Switchboard" };

export default function WallboardPage() {
  return (
    <div data-theme="floor">
      <Wallboard />
    </div>
  );
}
