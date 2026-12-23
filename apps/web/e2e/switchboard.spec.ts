import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  // Keep the floor quiet so the test controls who calls.
  await request.post("/api/traffic", { data: { level: "off" } });
  await request.post("/api/desk", { data: { action: "offline" } });
});

test("landing page leads to a compiled demo flow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("wired in the open");
  await page.getByRole("link", { name: "Open the IVR builder" }).click();
  await expect(page.getByTestId("compile-status")).toHaveText(/Compiled · 12 nodes/);
});

test("the compiler blocks a test call until every output is wired", async ({ page }) => {
  await page.goto("/builder");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByTestId("palette-hangup").click(); // no outputs, only unreachable: still compiles
  await expect(page.getByTestId("compile-status")).toHaveText(/Compiled/);
  await page.getByTestId("palette-say").click(); // an unwired output is an error
  await expect(page.getByTestId("compile-status")).toHaveText("1 error");
  await expect(page.getByTestId("dial")).toBeDisabled();
  await page.getByRole("button", { name: "Reset demo" }).click();
  await expect(page.getByTestId("dial")).toBeEnabled();
});

test("a simulated caller goes through the IVR and lands on your desk", async ({ page, context }) => {
  const wallboard = await context.newPage();
  await wallboard.goto("/wallboard");
  await wallboard.getByTestId("go-available").click();
  await expect(wallboard.getByTestId("desk-status")).toHaveText("Available");

  await page.goto("/builder");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("radio", { name: "Wed 10:00" }).click();
  await page.getByTestId("dial").click();
  await expect(page.getByTestId("phone-status")).toHaveText("Press a key");

  await page.keyboard.press("1");
  await expect(page.getByTestId("phone-status")).toHaveText("Enter digits, then #");
  for (const d of "45012345678") await page.keyboard.press(d);
  await page.keyboard.press("#");
  await expect(page.getByTestId("transcript")).toContainText("I have meter 4 5 0 1 2 3 4 5 6 7 8");

  // The queue engine offers the call to the human desk first.
  await expect(wallboard.getByTestId("desk-caller")).toHaveText("+2348031234567");
  await expect(wallboard.getByTestId("desk")).toContainText("45012345678");
  await wallboard.getByTestId("answer").click();
  await expect(page.getByTestId("transcript")).toContainText("Connected to You");

  await wallboard.getByTestId("hangup").click();
  await expect(wallboard.getByTestId("desk-status")).toHaveText("Wrap up");
});

test("after hours callers go straight to voicemail", async ({ page }) => {
  await page.goto("/builder");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("radio", { name: "Sun 23:00" }).click();
  await page.getByTestId("dial").click();
  await expect(page.getByTestId("transcript")).toContainText("Call ended in voicemail.");
});
