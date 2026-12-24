import { test, expect, type Page } from "@playwright/test";

async function mockAuthSession(page: Page) {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: "business-user", role: "business" },
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    })
  );
}

test.describe("Business onboarding", () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthSession(page);
  });

  test("submits a three-step business application", async ({ page }) => {
    await page.route("**/api/v1/business/applications", async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            data: {
              id: "application-1",
              companyName: "Acme Ltd",
              registrationNumber: "RC-123",
              contactEmail: "finance@acme.test",
              billingInfo: {
                billingName: "Acme Ltd",
                address: "1 Main Street",
                city: "Lagos",
                country: "Nigeria",
              },
              status: "pending",
              rejectionReason: null,
            },
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, data: null }),
      });
    });

    await page.goto("/business/onboarding");
    await page.getByLabel("Company name").fill("Acme Ltd");
    await page.getByLabel("Registration number").fill("RC-123");
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByLabel("Contact email").fill("finance@acme.test");
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByLabel("Billing name").fill("Acme Ltd");
    await page.getByLabel("Address").fill("1 Main Street");
    await page.getByLabel("City").fill("Lagos");
    await page.getByLabel("Country").fill("Nigeria");
    await page.getByRole("button", { name: "Submit application" }).click();

    await expect(
      page.getByRole("heading", { name: "Your application is under review" })
    ).toBeVisible();
  });

  test("shows the bulk gifting gate until approval", async ({ page }) => {
    await page.route("**/api/v1/business/applications", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: { status: "pending" },
        }),
      })
    );

    await page.goto("/business/bulk-gifts");

    await expect(
      page.getByRole("heading", { name: "Bulk gifting is not available yet" })
    ).toBeVisible();
    await expect(page.getByLabel("Recipients CSV")).toHaveCount(0);
  });

  test("shows bulk gifting after approval", async ({ page }) => {
    await page.route("**/api/v1/business/applications", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: { status: "approved" },
        }),
      })
    );

    await page.goto("/business/bulk-gifts");

    await expect(page.getByRole("heading", { name: "Create bulk gifts" })).toBeVisible();
    await expect(page.getByLabel("Recipients CSV")).toBeVisible();
  });
});
