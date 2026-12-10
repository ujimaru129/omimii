import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { theme } from "../src/config";

export default function RootLayout() {
  return (
    <>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.bg },
          headerTintColor: theme.text,
          contentStyle: { backgroundColor: theme.bg },
        }}
      />
    </>
  );
}
