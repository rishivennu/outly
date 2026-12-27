"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { majorToMinor } from "@/components/admin/store/form";
import { api } from "@/lib/client/api";

/* R1597 start a seller product: a title and a price make the draft; the editor does the rest. */
export function NewSellerProduct({ minMajor, maxMajor }: { minMajor: number; maxMajor: number }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const priceMinor = majorToMinor(price);
    if (title.trim().length < 3) return setError("Give it a title.");
    if (priceMinor === null) return setError("Type the price as a number, like 499.");
    setBusy(true);
    setError("");
    try {
      const r = await api<{ product: { id: string } }>("/api/sell/products", { method: "POST", json: { title: title.trim(), priceMinor, promoPriceMinor: null } });
      router.push(`/sell/products/${r.product.id}`);
      return;
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
      <div className="grid gap-1.5">
        <Label htmlFor="np-title">Title</Label>
        <Input id="np-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="np-price">Price in ₹</Label>
        <Input id="np-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={`${minMajor} to ${maxMajor}`} />
      </div>
      <Button type="submit" variant="lime" disabled={busy}>
        <Plus className="h-4 w-4" aria-hidden /> {busy ? "Creating…" : "New product"}
      </Button>
      {error && (
        <p role="alert" className="text-[14px] font-medium text-[hsl(0_72%_38%)] dark:text-destructive sm:col-span-3">
          {error}
        </p>
      )}
    </form>
  );
}
