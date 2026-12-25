import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';

export interface Vendor {
  id: string;
  name: string;
  specialty?: string;
  company_name?: string;
  specialization?: string[];
  phone?: string;
  email?: string;
  address?: string;
  rating?: number;
  status?: string;
  unit_rate?: number;
  experience_years?: number;
  profile_image?: string;
  total_jobs?: number;
  verified_at?: string;
  total_reviews?: number;
  created_at: string;
  updated_at: string;
}

type Provider = Database["public"]["Tables"]["service_providers"]["Row"];

// Keep the existing vendor route ID used by maintenance_requests and the read-only
// compatibility view, while reading authoritative records from service_providers.
export function mapVendor(p: Provider): Vendor {
  const source = p.source_data && typeof p.source_data === "object" && !Array.isArray(p.source_data) ? p.source_data : {};
  return {
    id: (p.primary_source_type === "vendor" ? p.primary_source_id : p.id) ?? p.id,
    name: p.display_name ?? "",
    company_name: p.legal_name ?? undefined,
    specialization: p.specialization_summary?.split(/,\s*/).filter(Boolean) ?? [],
    phone: p.phone ?? undefined,
    email: p.email ?? undefined,
    address: typeof source.address === "string" ? source.address : undefined,
    rating: p.rating ?? undefined,
    status: p.status ?? undefined,
    unit_rate: p.standard_rate ?? undefined,
    experience_years: p.experience_years ?? undefined,
    profile_image: p.profile_image ?? undefined,
    verified_at: p.verified_at ?? undefined,
    total_reviews: p.total_reviews ?? undefined,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

export const useVendors = () => {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchVendors = async () => {
    try {
      setLoading(true);
      setError(null);
      const { data, error } = await supabase.from("service_providers")
        .select("*").eq("provider_kind", "vendor")
        .order("created_at", { ascending: false }).limit(1000);
      if (error) throw error;
      setVendors((data ?? []).map(mapVendor));
    } catch (err) {
      setError(err && typeof err === "object" && "message" in err ? String(err.message) : "خطأ في تحميل البيانات");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchVendors();
    const channel = supabase.channel(`vendors-changes-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_providers" }, () => void fetchVendors())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, []);

  return { vendors, loading, error, refetch: fetchVendors };
};
