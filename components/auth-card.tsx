import { ShieldCheck } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SERVICE_NAME } from "@/lib/brand";

/** ログイン前の画面（パスワード再設定など）の共通の枠 */
export function AuthCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-1 flex-col items-center justify-center bg-muted/30 px-4 py-6">
      <div className="flex w-full max-w-md flex-col gap-6">
        <span className="mx-auto flex size-12 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <ShieldCheck className="size-7" />
        </span>
        <p className="-mt-2 text-center text-sm font-medium text-muted-foreground" data-testid="service-name">
          {SERVICE_NAME}
        </p>
        <Card>
          <CardHeader>
            <CardTitle>{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}
