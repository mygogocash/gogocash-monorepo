import type { DefaultSession } from "next-auth";
import type { AdminCountrySet, AdminGeoScope } from "@/lib/rbac/geoScope";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      apiRole?: string;
      role?: string;
      permissions?: string[];
      scope?: AdminGeoScope;
      countrySet?: AdminCountrySet;
    } & DefaultSession["user"];
    expires: string;
  }

  interface User {
    id: string;
    accessToken?: string;
    apiRole?: string;
    role?: string;
    permissions?: string[];
    rememberMe?: boolean;
    scope?: AdminGeoScope;
    countrySet?: AdminCountrySet;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    accessToken?: string;
    apiRole?: string;
    role?: string;
    permissions?: string[];
    rememberMe?: boolean;
    scope?: AdminGeoScope;
    countrySet?: AdminCountrySet;
  }
}
