// Test-only loader: resolves "react-native" to an in-memory mock.
const MOCK_URL = "dashlink-test:react-native-mock";

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "react-native") return { url: MOCK_URL, shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === MOCK_URL) {
    return {
      format: "module",
      shortCircuit: true,
      source: "export const NativeModules = { get Dashlink() { return globalThis.__DASHLINK_NATIVE__; } };\nexport const Platform = { OS: 'android' };\n",
    };
  }
  return nextLoad(url, context);
}
