package org.json;

import java.util.HashMap;
import java.util.Map;

/**
 * Compile-time stand-in for {@code org.json.JSONObject}.
 *
 * <p>A small real parser covering what {@code SnapMessagingService} reads: objects,
 * strings (with the standard escapes), numbers, booleans and null. Arrays are not
 * supported and raise {@link JSONException}, so an input outside that subset fails
 * loudly rather than parsing to a silent wrong answer.
 */
public class JSONObject {

    private final Map<String, Object> values;

    public JSONObject(String json) throws JSONException {
        Parser parser = new Parser(json == null ? "" : json);
        this.values = parser.readObject().values;
        parser.skipWhitespace();
        if (!parser.atEnd()) {
            throw new JSONException("Trailing characters at " + parser.pos);
        }
    }

    private JSONObject(Map<String, Object> values) {
        this.values = values;
    }

    public JSONObject optJSONObject(String name) {
        Object value = values.get(name);
        return value instanceof JSONObject ? (JSONObject) value : null;
    }

    public String optString(String name) {
        return optString(name, "");
    }

    public String optString(String name, String fallback) {
        Object value = values.get(name);
        if (value == null || value == NULL) {
            return fallback;
        }
        return value instanceof JSONObject ? fallback : String.valueOf(value);
    }

    private static final Object NULL = new Object();

    private static final class Parser {
        private final String s;
        private int pos;

        Parser(String s) {
            this.s = s;
        }

        boolean atEnd() {
            return pos >= s.length();
        }

        void skipWhitespace() {
            while (!atEnd() && Character.isWhitespace(s.charAt(pos))) {
                pos++;
            }
        }

        char next() throws JSONException {
            if (atEnd()) {
                throw new JSONException("Unexpected end of input");
            }
            return s.charAt(pos++);
        }

        void expect(char c) throws JSONException {
            skipWhitespace();
            char got = next();
            if (got != c) {
                throw new JSONException("Expected '" + c + "' at " + (pos - 1) + ", got '" + got + "'");
            }
        }

        JSONObject readObject() throws JSONException {
            expect('{');
            Map<String, Object> map = new HashMap<>();
            skipWhitespace();
            if (!atEnd() && s.charAt(pos) == '}') {
                pos++;
                return new JSONObject(map);
            }
            while (true) {
                skipWhitespace();
                String key = readString();
                expect(':');
                map.put(key, readValue());
                skipWhitespace();
                char c = next();
                if (c == '}') {
                    return new JSONObject(map);
                }
                if (c != ',') {
                    throw new JSONException("Expected ',' or '}' at " + (pos - 1));
                }
            }
        }

        Object readValue() throws JSONException {
            skipWhitespace();
            if (atEnd()) {
                throw new JSONException("Unexpected end of input");
            }
            char c = s.charAt(pos);
            if (c == '{') {
                return readObject();
            }
            if (c == '"') {
                return readString();
            }
            if (c == '[') {
                throw new JSONException("Arrays are not supported by the harness JSONObject");
            }
            if (s.startsWith("true", pos)) {
                pos += 4;
                return Boolean.TRUE;
            }
            if (s.startsWith("false", pos)) {
                pos += 5;
                return Boolean.FALSE;
            }
            if (s.startsWith("null", pos)) {
                pos += 4;
                return NULL;
            }
            int start = pos;
            while (!atEnd() && "+-0123456789.eE".indexOf(s.charAt(pos)) >= 0) {
                pos++;
            }
            if (start == pos) {
                throw new JSONException("Unexpected character '" + c + "' at " + pos);
            }
            return s.substring(start, pos);
        }

        String readString() throws JSONException {
            if (next() != '"') {
                throw new JSONException("Expected string at " + (pos - 1));
            }
            StringBuilder out = new StringBuilder();
            while (true) {
                char c = next();
                if (c == '"') {
                    return out.toString();
                }
                if (c != '\\') {
                    out.append(c);
                    continue;
                }
                char e = next();
                switch (e) {
                    case '"': out.append('"'); break;
                    case '\\': out.append('\\'); break;
                    case '/': out.append('/'); break;
                    case 'b': out.append('\b'); break;
                    case 'f': out.append('\f'); break;
                    case 'n': out.append('\n'); break;
                    case 'r': out.append('\r'); break;
                    case 't': out.append('\t'); break;
                    case 'u':
                        if (pos + 4 > s.length()) {
                            throw new JSONException("Bad unicode escape at " + pos);
                        }
                        out.append((char) Integer.parseInt(s.substring(pos, pos + 4), 16));
                        pos += 4;
                        break;
                    default:
                        throw new JSONException("Bad escape '\\" + e + "' at " + (pos - 1));
                }
            }
        }
    }
}
