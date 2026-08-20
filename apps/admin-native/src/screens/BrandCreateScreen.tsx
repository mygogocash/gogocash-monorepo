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
import {
  canMutateGlobalBrand,
  filterBrandCountries,
} from "@admin/auth/adminGeoScope";
import type { AdminPickedImage } from "@admin/media/adminMediaTypes";
import { type ImagePickerLike, pickImage } from "@admin/media/pickImage";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  inputStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

type Slot = "logo" | "logoCircle" | "banner";

const SLOT_LABEL: Record<Slot, string> = {
  logo: "Square logo (required)",
  logoCircle: "Circle logo",
  banner: "Banner",
};

export function BrandCreateScreen({ picker }: { picker: ImagePickerLike }) {
  const styles = useThemedStyles(createBrandCreateStyles);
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
  const countrySet =
    sessionState.status === "signed-in"
      ? sessionState.identity.countrySet
      : undefined;
  const countryOptions = filterBrandCountries(BRAND_COUNTRIES, countrySet);
  const selectedCountry = countryOptions.includes(country)
    ? country
    : (countryOptions[0] ?? "Thailand");
  const mayMutateGlobal = canMutateGlobalBrand(
    sessionState.status === "signed-in"
      ? (sessionState.identity.scope?.kind ?? "hq")
      : "hq",
  );

  const run = useCallback(async () => {
    const logo = images.logo;
    if (!logo) return; // request() already refused this path
    const brand = await createBrand(await getSharedAdminApiClient(), {
      name,
      country: selectedCountry,
      isGlobal: mayMutateGlobal && isGlobal,
      categories: categories.split(","),
      shopSlug,
      shopVisible,
      logo,
      logoCircle: images.logoCircle,
      banner: images.banner,
    });
    // Server truth: the derived slug is what customers will see in URLs.
    setCreated(brand.brand_slug ?? brand._id);
  }, [
    name,
    selectedCountry,
    mayMutateGlobal,
    isGlobal,
    categories,
    shopSlug,
    shopVisible,
    images,
  ]);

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
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={name}
      />

      {/* Six fixed markets — free text here would mint typo-countries. */}
      <View style={styles.countries}>
        {countryOptions.map((option) => (
          <Pressable
            accessibilityLabel={`Country ${option}`}
            accessibilityRole="button"
            accessibilityState={{ selected: selectedCountry === option }}
            key={option}
            onPress={() => setCountry(option)}
            style={
              selectedCountry === option
                ? styles.countryOnButton
                : styles.countryButton
            }
          >
            <Text
              style={
                selectedCountry === option
                  ? styles.countryOnText
                  : styles.countryText
              }
            >
              {option}
            </Text>
          </Pressable>
        ))}
      </View>

      {mayMutateGlobal ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setIsGlobal((v) => !v)}
          style={styles.toggleButton}
        >
          <Text style={styles.toggleText}>
            {isGlobal ? "Global brand: yes" : "Global brand: no"}
          </Text>
        </Pressable>
      ) : null}

      <TextInput
        accessibilityLabel="Categories"
        autoCapitalize="none"
        onChangeText={setCategories}
        placeholder="Categories (comma separated)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={categories}
      />
      <TextInput
        accessibilityLabel="Shop slug"
        autoCapitalize="none"
        onChangeText={setShopSlug}
        placeholder="Shop slug (optional)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={shopSlug}
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => setShopVisible((v) => !v)}
        style={styles.toggleButton}
      >
        <Text style={styles.toggleText}>
          {shopVisible ? "Shop visible: yes" : "Shop visible: no"}
        </Text>
      </Pressable>

      {(Object.keys(SLOT_LABEL) as Slot[]).map((slot) => (
        <Pressable
          accessibilityLabel={`Pick ${SLOT_LABEL[slot]}`}
          accessibilityRole="button"
          key={slot}
          onPress={() => void pick(slot)}
          style={styles.pickButton}
        >
          <Text style={styles.pickText}>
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

      <Pressable
        accessibilityRole="button"
        onPress={ask}
        style={styles.submitButton}
      >
        <Text style={styles.submitText}>Review brand</Text>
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

/**
 * Nine tap targets on this screen were bare `Text` inside a `Pressable`. The six
 * country chips sat at roughly 24pt — the smallest interactive control found in
 * the app — and the two toggles and the three picker rows at roughly 32pt. All
 * of them now go through `buttonStyle` and its 44pt floor
 * (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * The selected country was signalled by WEIGHT ALONE (700 vs 400 at the same
 * size and colour), which is not a reliable difference at 13pt. It now carries
 * the filled primary treatment, and `accessibilityState.selected` says the same
 * thing to a screen reader.
 *
 * `input` also had `borderWidth: 1` with no `borderColor`, which React Native
 * resolves to BLACK — all three fields drew an opaque black frame.
 */
function createBrandCreateStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    countries: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    countryButton: buttonStyle(t.colors, "secondary"),
    countryText: buttonTextStyle(t.colors, "secondary"),
    countryOnButton: buttonStyle(t.colors, "primary"),
    countryOnText: buttonTextStyle(t.colors, "primary"),
    toggleButton: {
      ...buttonStyle(t.colors, "secondary"),
      alignItems: "flex-start",
    },
    toggleText: buttonTextStyle(t.colors, "secondary"),
    pickButton: {
      ...buttonStyle(t.colors, "secondary"),
      alignItems: "flex-start",
    },
    pickText: buttonTextStyle(t.colors, "secondary"),
    submitButton: buttonStyle(t.colors, "primary"),
    submitText: buttonTextStyle(t.colors, "primary"),
    error: { ...typeScale.body, color: t.colors.dangerText },
    /** `accentText`, never `accent`: mint on the canvas is 1.99:1. */
    done: { ...typeScale.value, color: t.colors.accentText },
  });
}
