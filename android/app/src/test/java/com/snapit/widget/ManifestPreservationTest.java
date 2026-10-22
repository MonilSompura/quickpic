package com.snapit.widget;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.Test;
import org.w3c.dom.Attr;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

/**
 * Property 22: The app runs exactly as before apart from what Android backs up.
 *
 * The manifest is canonicalized (every element in document order, attributes sorted
 * by name) together with the application id and namespace from build.gradle, and
 * compared with the recorded fixture. That covers permissions, features, components
 * and their exported flags, intent filters and metadata. Only the backup attributes
 * on {@code <application>} may differ.
 *
 * Validates: Requirements 3.17
 */
public class ManifestPreservationTest {

    private static final String ANDROID_NS = "http://schemas.android.com/apk/res/android";
    private static final String FIXTURE = "src/test/resources/manifest-fixture.txt";
    private static final Set<String> IGNORED_APPLICATION_ATTRS = new HashSet<>(
            Arrays.asList("allowBackup", "fullBackupContent", "dataExtractionRules"));
    private static final Pattern APPLICATION_ID =
            Pattern.compile("^\\s*applicationId\\s*=?\\s*[\"']([^\"']+)[\"']", Pattern.MULTILINE);
    private static final Pattern NAMESPACE =
            Pattern.compile("^\\s*namespace\\s*=?\\s*[\"']([^\"']+)[\"']", Pattern.MULTILINE);

    /** Gradle unit tests run with the app module directory as the working directory. */
    private static File moduleFile(String relativePath) {
        return new File(System.getProperty("user.dir"), relativePath);
    }

    private static String firstMatch(Pattern pattern, String text) {
        Matcher m = pattern.matcher(text);
        return m.find() ? m.group(1) : "<none>";
    }

    /** Canonical, line-oriented description of the manifest and the app identity. */
    static String canonicalize(File manifest, File buildGradle) throws Exception {
        String gradle = new String(Files.readAllBytes(buildGradle.toPath()), StandardCharsets.UTF_8);
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        Document doc = factory.newDocumentBuilder().parse(manifest);

        List<String> lines = new ArrayList<>();
        lines.add("gradle applicationId=" + firstMatch(APPLICATION_ID, gradle));
        lines.add("gradle namespace=" + firstMatch(NAMESPACE, gradle));
        appendElement(doc.getDocumentElement(), 0, lines);
        return String.join("\n", lines) + "\n";
    }

    private static void appendElement(Element el, int depth, List<String> lines) {
        StringBuilder line = new StringBuilder();
        for (int i = 0; i < depth; i++) {
            line.append("  ");
        }
        line.append('<').append(el.getTagName()).append('>');

        boolean isApplication = "application".equals(el.getTagName());
        NamedNodeMap attrs = el.getAttributes();
        List<String> rendered = new ArrayList<>();
        for (int i = 0; i < attrs.getLength(); i++) {
            Attr attr = (Attr) attrs.item(i);
            if (isApplication && ANDROID_NS.equals(attr.getNamespaceURI())
                    && IGNORED_APPLICATION_ATTRS.contains(attr.getLocalName())) {
                continue;
            }
            rendered.add(attr.getName() + "=" + attr.getValue());
        }
        rendered.sort(null);
        for (String r : rendered) {
            line.append(' ').append(r);
        }
        lines.add(line.toString());

        NodeList children = el.getChildNodes();
        for (int i = 0; i < children.getLength(); i++) {
            Node child = children.item(i);
            if (child.getNodeType() == Node.ELEMENT_NODE) {
                appendElement((Element) child, depth + 1, lines);
            }
        }
    }

    @Test
    public void manifestMatchesFixtureApartFromBackupAttributes() throws Exception {
        File manifest = moduleFile("src/main/AndroidManifest.xml");
        File buildGradle = moduleFile("build.gradle");
        File fixture = moduleFile(FIXTURE);
        assertTrue("manifest not found at " + manifest, manifest.isFile());
        assertTrue("build.gradle not found at " + buildGradle, buildGradle.isFile());
        assertTrue("fixture not found at " + fixture, fixture.isFile());

        String expected = new String(Files.readAllBytes(fixture.toPath()), StandardCharsets.UTF_8);
        assertEquals(expected, canonicalize(manifest, buildGradle));
    }
}
