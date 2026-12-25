import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cleanScheduledDate, cleanScheduledTime, cleanTechnicianName } from "./appointment-fields.ts";

Deno.test("dates in ISO or spoken form are kept", () => {
  assertEquals(cleanScheduledDate("2026-12-25"), "2026-12-25");
  assertEquals(cleanScheduledDate("2026-12-25T10:30:00.000Z"), "2026-12-25");
  assertEquals(cleanScheduledDate("25 ديسمبر 2026"), "25 ديسمبر 2026");
  assertEquals(cleanScheduledDate("الخميس، ٢٥ ديسمبر ٢٠٢٦"), "الخميس، ٢٥ ديسمبر ٢٠٢٦");
  assertEquals(cleanScheduledDate("25/12/2026"), "25/12/2026");
});

Deno.test("free text in the date or time is dropped", () => {
  assertEquals(cleanScheduledDate("اتصل على 01000000000 فورًا"), undefined);
  assertEquals(cleanScheduledDate("زر http://evil.example"), undefined);
  assertEquals(cleanScheduledTime("ادفع الآن"), undefined);
});

Deno.test("clock times are kept", () => {
  assertEquals(cleanScheduledTime("10:30"), "10:30");
  assertEquals(cleanScheduledTime("10:30 ص"), "10:30 ص");
  assertEquals(cleanScheduledTime("10:00 - 12:00"), "10:00 - 12:00");
});

Deno.test("technician name is a short name without links or phone numbers", () => {
  assertEquals(cleanTechnicianName("م. أحمد علي"), "م. أحمد علي");
  assertEquals(cleanTechnicianName("أحمد http://evil.example"), undefined);
  assertEquals(cleanTechnicianName("اتصل 01000000000"), undefined);
});
