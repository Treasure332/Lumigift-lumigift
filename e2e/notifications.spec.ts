/**
 * e2e: Notifications page
 *
 * Covers:
 *  1. Notifications list renders
 *  2. Marking a notification as read updates the UI
 *  3. Notification bell badge count decrements after marking as read
 *  4. Empty state renders when there are no notifications
 */

import { test, expect, type Page } from "@playwright/test";

const NOTIFICATIONS_URL = "/notifications";

interface MockNotification {
  id: string;
  user_id: string;
  type: string;
  message: string;
  read_at: string | null;
  created_at: string;
}

function makeNotifications(): MockNotification[] {
  return [
    {
      id: "notif-001",
      user_id: "test-user-id",
      type: "gift_unlocked",
      message: "Your gift to Alice has unlocked.",
      read_at: null,
      created_at: new Date().toISOString(),
    },
    {
      id: "notif-002",
      user_id: "test-user-id",
      type: "gift_claimed",
      message: "Bob claimed your gift.",
      read_at: null,
      created_at: new Date().toISOString(),
    },
  ];
}

function makePaginatedNotifications(count: number): MockNotification[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `notif-${String(index + 1).padStart(3, "0")}`,
    user_id: "test-user-id",
    type: index === 0 ? "gift_funded" : "gift_claimed",
    message: `Notification ${index + 1}`,
    read_at: null,
    created_at: new Date(Date.now() - index * 1000).toISOString(),
  }));
}

async function mockAuthSession(page: Page) {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: "test-user-id", phone: "+2348012345678" },
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    })
  );
}

/** Stateful mock of GET/PATCH /api/v1/notifications. */
async function mockNotificationsApi(page: Page, notifications: MockNotification[]) {
  const unread = () => notifications.filter((n) => !n.read_at).length;

  await page.route("**/api/v1/notifications*", async (route) => {
    const request = route.request();

    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as { ids?: string[]; all?: boolean };
      const now = new Date().toISOString();
      for (const n of notifications) {
        if (body.all || body.ids?.includes(n.id)) n.read_at = n.read_at ?? now;
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, data: { unreadCount: unread() } }),
      });
    }

    const url = new URL(request.url());
    const limit = parseInt(url.searchParams.get("limit") ?? "20", 10);
    const offset = parseInt(url.searchParams.get("offset") ?? "0", 10);

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          notifications: notifications.slice(offset, offset + limit),
          unreadCount: unread(),
          total: notifications.length,
        },
      }),
    });
  });
}

test.describe("Notifications page", () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthSession(page);
  });

  test("renders the notifications list", async ({ page }) => {
    await mockNotificationsApi(page, makeNotifications());
    await page.goto(NOTIFICATIONS_URL);

    const list = page.getByRole("list", { name: "2 notifications" });
    await expect(list).toBeVisible();
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(page.getByText("Your gift to Alice has unlocked.")).toBeVisible();
    await expect(page.getByLabel("2 unread")).toBeVisible();
  });

  test("marks a notification as read and updates the UI", async ({ page }) => {
    await mockNotificationsApi(page, makeNotifications());
    await page.goto(NOTIFICATIONS_URL);

    const markButtons = page.getByRole("button", { name: "Mark this notification as read" });
    await expect(markButtons).toHaveCount(2);

    await markButtons.first().click();

    await expect(markButtons).toHaveCount(1);
    await expect(page.getByLabel("1 unread")).toBeVisible();
  });

  test("marks all notifications as read", async ({ page }) => {
    await mockNotificationsApi(page, makeNotifications());
    await page.goto(NOTIFICATIONS_URL);

    await page.getByRole("button", { name: "Mark all as read" }).click();

    await expect(page.getByLabel("0 unread")).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark all as read" })).toHaveCount(0);
    await expect(page.getByText("Read")).toHaveCount(2);
  });

  test("bell badge count decrements after marking as read", async ({ page }) => {
    await mockNotificationsApi(page, makeNotifications());
    await page.goto(NOTIFICATIONS_URL);

    await expect(page.getByRole("link", { name: "Notifications, 2 unread" })).toBeVisible();

    await page.getByRole("button", { name: "Mark this notification as read" }).first().click();
    await expect(page.getByLabel("1 unread")).toBeVisible();

    // The bell polls for its count; reload to pick up the server-side change.
    await page.reload();
    await expect(page.getByRole("link", { name: "Notifications, 1 unread" })).toBeVisible();
  });

  test("shows the empty state when there are no notifications", async ({ page }) => {
    await mockNotificationsApi(page, []);
    await page.goto(NOTIFICATIONS_URL);

    await expect(
      page.getByRole("status").filter({ hasText: "You have no notifications yet." })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark all as read" })).toHaveCount(0);
  });

  test("loads the next page of notifications", async ({ page }) => {
    await mockNotificationsApi(page, makePaginatedNotifications(21));
    await page.goto(NOTIFICATIONS_URL);

    await expect(page.getByRole("list", { name: "21 notifications" })).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(20);
    await expect(page.getByText("Gift funded")).toBeVisible();
    await expect(page.getByText("💰")).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();

    await page.getByRole("button", { name: "Load more" }).click();

    await expect(page.getByRole("listitem")).toHaveCount(21);
    await expect(page.getByText("Notification 21")).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  });

  test("polls for notifications every 60 seconds", async ({ page }) => {
    await page.clock.install();
    const notifications = makeNotifications();
    await mockNotificationsApi(page, notifications);
    await page.goto(NOTIFICATIONS_URL);

    await expect(page.getByRole("listitem")).toHaveCount(2);
    notifications.push({
      id: "notif-003",
      user_id: "test-user-id",
      type: "occasion_reminder",
      message: "A birthday is coming up.",
      read_at: null,
      created_at: new Date().toISOString(),
    });

    await page.clock.fastForward(60_000);

    await expect(page.getByText("A birthday is coming up.")).toBeVisible();
    await expect(page.getByLabel("3 unread")).toBeVisible();
  });
});
