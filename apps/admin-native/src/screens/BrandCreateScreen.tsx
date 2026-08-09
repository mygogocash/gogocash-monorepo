/**
 * /brands/create-brand — create a canonical brand, with its media.
 *
 * First media-carrying write on native. The picker is injected so tests run
 * without the native module; production passes expo-image-picker from the
 * route file.
 */
import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  type BrandCountry,
  BRAND_COUNTRIES,
  assertBrandCreatable,
  createBrand,
  describeBrandCreate,
} from "@admin/api/brandCreateApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import type { AdminPickedImage } from "@admin/media/adminMediaTypes";
import { type ImagePickerLike, pickImage } from "@admin/media/pickImage";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";

type Slot = "logo" | "logoCircle" | "banner";

const SLOT_LABEL: Record<Slot, string> = {
  logo: "Square logo (required)",
  logoCircle: "Circle logo",
  banner: "Banner",
};

export function BrandCreateScreen({ picker }: { picker: ImagePickerLike }) {
  const [name, setName] = useState("");
  const [country, setCountry] = useState<BrandCountry>("Thailand");
  const [isGlobal, setIsGlobal] = useState(false);
  const [categories, setCategories] = useState("");
  const [shopSlug, setShopSlug] = useState("");
  const [shopVisible, setShopVisible] = useState(true);
  const [images, setImages] = useState<Partial<Record<Slot, AdminPickedImage>>>(
    {},
  );
  const [invalid, setInvalid] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  const { state: sessionState } = useSharedAdminSession();

  const run = useCallback(async () => {
    const logo = images.logo;
    if (!logo) return; // request() already refused this path
    const brand = await createBrand(await getSharedAdminApiClient(), {
      name,
      country,
      isGlobal,
      categories: categories.split(","),
      shopSlug,
      shopVisible,
      logo,
      logoCircle: images.logoCircle,
      banner: images.banner,
    });
    // Server truth: the derived slug is what customers will see in URLs.
    setCreated(brand.brand_slug ?? brand._id);
  }, [name, country, isGlobal, categories, shopSlug, shopVisible, images]);

  // Default deny: the server has to say yes, and it re-says it every refresh.
  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;
  const mutation = useConfirmedMutation(run, { writesEnabled });

  const pick = async (slot: Slot) => {
    try {
      setInvalid(null);
      const image = await pickImage(picker);
      // Cancel is a choice, not an error — leave the slot as it was.
      if (image) setImages((current) => ({ ...current, [slot]: image }));
    } catch (caught) {
      setInvalid(caught instanceof Error ? caught.message : "Could not pick.");
    }
  };

  const ask = () => {
    try {
      setInvalid(null);
      assertBrandCreatable({ name, logo: images.logo ?? null });
      const { effect, consequences } = describeBrandCreate({
        name,
        country,
        isGlobal,
      });
      mutation.request({ effect, band: "catalog", consequences });
    } catch (caught) {
      setInvalid(caught instanceof Error ? caught.message : "Cannot continue.");
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Create brand</Text>

      <TextInput
        accessibilityLabel="Brand name"
        onChangeText={setName}
        placeholder="Brand name"
        style={styles.input}
        value={name}
      />

      {/* Six fixed markets — free text here would mint typo-countries. */}
      <View style={styles.countries}>
        {BRAND_COUNTRIES.map((option) => (
          <Pressable
            accessibilityLabel={`Country ${option}`}
            accessibilityRole="button"
            key={option}
            onPress={() => setCountry(option)}
          >
            <Text
              style={country === option ? styles.countryOn : styles.country}
            >
              {option}
            </Text>
          </Pressable>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => setIsGlobal((v) => !v)}
      >
        <Text style={styles.toggle}>
          {isGlobal ? "Global brand: yes" : "Global brand: no"}
        </Text>
      </Pressable>

      <TextInput
        accessibilityLabel="Categories"
        autoCapitalize="none"
        onChangeText={setCategories}
        placeholder="Categories (comma separated)"
        style={styles.input}
        value={categories}
      />
      <TextInput
        accessibilityLabel="Shop slug"
        autoCapitalize="none"
        onChangeText={setShopSlug}
        placeholder="Shop slug (optional)"
        style={styles.input}
        value={shopSlug}
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => setShopVisible((v) => !v)}
      >
        <Text style={styles.toggle}>
          {shopVisible ? "Shop visible: yes" : "Shop visible: no"}
        </Text>
      </Pressable>

      {(Object.keys(SLOT_LABEL) as Slot[]).map((slot) => (
        <Pressable
          accessibilityLabel={`Pick ${SLOT_LABEL[slot]}`}
          accessibilityRole="button"
          key={slot}
          onPress={() => void pick(slot)}
        >
          <Text style={styles.pickRow}>
            {SLOT_LABEL[slot]}: {images[slot]?.name ?? "none"}
          </Text>
        </Pressable>
      ))}

      {invalid ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {invalid}
        </Text>
      ) : null}

      {created ? (
        // Stated only after the server answered, and it shows the DERIVED slug
        // — the thing the operator did not type and most needs to see.
        <Text style={styles.done}>Created: {created}</Text>
      ) : null}

      <Pressable accessibilityRole="button" onPress={ask}>
        <Text style={styles.submit}>Review brand</Text>
      </Pressable>

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={mutation.cancel}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 16, fontWeight: "600" },
  input: { borderRadius: 8, borderWidth: 1, padding: 10 },
  countries: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  country: { fontSize: 13, paddingVertical: 4 },
  countryOn: { fontSize: 13, fontWeight: "700", paddingVertical: 4 },
  toggle: { fontSize: 14, paddingVertical: 6 },
  pickRow: { fontSize: 14, paddingVertical: 6 },
  submit: { fontSize: 15, fontWeight: "600", paddingVertical: 10 },
  error: { fontSize: 13 },
  done: { fontSize: 14, fontWeight: "500" },
});
