package com.snapit.widget;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * Property 3: Credentials and widget image are not backed up.
 *
 * Auto Backup and device-to-device transfer are driven entirely by the manifest's
 * backup attributes and the data-extraction rules it references. Every app data
 * domain must be excluded from both, so the widget prefs (which hold the refresh
 * token), the cached widget image and the WebView auth store never leave the device.
 *
 * Validates: Requirements 2.5
 */
public class BackupRulesTest {

    private static final String ANDROID_NS = "http://schemas.android.com/apk/res/android";
    private static final List<String> DOMAINS =
            Arrays.asList("root", "file", "database", "sharedpref", "external");
    private static final List<String> SECTIONS = Arrays.asList("cloud-backup", "device-transfer");

    /** Gradle unit tests run with the app module directory as the working directory. */
    private static File moduleFile(String relativePath) {
        return new File(System.getProperty("user.dir"), relativePath);
    }

    private static Document parse(File file) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        DocumentBuilder builder = factory.newDocumentBuilder();
        return builder.parse(file);
    }

    private static Element application() throws Exception {
        File manifest = moduleFile("src/main/AndroidManifest.xml");
        assertTrue("manifest not found at " + manifest, manifest.isFile());
        NodeList apps = parse(manifest).getElementsByTagName("application");
        assertEquals("expected exactly one <application>", 1, apps.getLength());
        return (Element) apps.item(0);
    }

    @Test
    public void manifestDisablesBackup() throws Exception {
        assertEquals("android:allowBackup", "false",
                application().getAttributeNS(ANDROID_NS, "allowBackup"));
    }

    @Test
    public void manifestReferencesDataExtractionRules() throws Exception {
        assertEquals("android:dataExtractionRules", "@xml/data_extraction_rules",
                application().getAttributeNS(ANDROID_NS, "dataExtractionRules"));
    }

    @Test
    public void extractionRulesExcludeEveryDomainForBackupAndTransfer() throws Exception {
        File rules = moduleFile("src/main/res/xml/data_extraction_rules.xml");
        assertTrue("data extraction rules not found at " + rules, rules.isFile());
        Document doc = parse(rules);

        for (String section : SECTIONS) {
            NodeList sections = doc.getElementsByTagName(section);
            assertEquals("expected exactly one <" + section + ">", 1, sections.getLength());
            Element sectionEl = (Element) sections.item(0);
            assertNotNull(sectionEl);

            Set<String> excluded = new HashSet<>();
            NodeList excludes = sectionEl.getElementsByTagName("exclude");
            for (int i = 0; i < excludes.getLength(); i++) {
                Element exclude = (Element) excludes.item(i);
                if (".".equals(exclude.getAttribute("path"))) {
                    excluded.add(exclude.getAttribute("domain"));
                }
            }
            for (String domain : DOMAINS) {
                assertTrue("<" + section + "> must exclude domain=\"" + domain + "\" path=\".\"",
                        excluded.contains(domain));
            }
        }
    }
}
