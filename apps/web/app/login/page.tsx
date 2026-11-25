import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authMode } from "@/lib/auth/mode";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <div className="mx-auto max-w-sm py-12">
      <Card>
        <CardHeader>
          <CardTitle>Sign in to ProRez</CardTitle>
          <CardDescription>Your jobs, skills and documents, on every computer.</CardDescription>
        </CardHeader>
        <CardContent>
          <Suspense fallback={null}>
            <LoginBody searchParams={searchParams} />
          </Suspense>
        </CardContent>
      </Card>
    </div>
  );
}

async function LoginBody({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const params = await searchParams;
  if (authMode(process.env) !== "supabase") {
    return <p className="text-sm text-muted-foreground">This ProRez instance runs in local single-user mode; no sign-in is needed.</p>;
  }
  const next = typeof params.next === "string" ? params.next : "/";
  return (
    <>
      {params.error === "not_authorized" ? (
        <p role="alert" className="mb-4 text-sm text-destructive">This account is not authorised for this ProRez instance. Sign in with the owner account.</p>
      ) : null}
      <LoginForm next={next} />
    </>
  );
}
