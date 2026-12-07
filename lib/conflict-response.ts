import { NextResponse } from "next/server";

/** 409 returned when the redirects changed after the caller loaded them (see redirects-version.ts). */
export const conflictResponse = () =>
  NextResponse.json(
    {
      error:
        "The redirects were changed by someone else after you loaded this page. The list has been refreshed; please review it and try again.",
      code: "conflict",
    },
    { status: 409 },
  );
