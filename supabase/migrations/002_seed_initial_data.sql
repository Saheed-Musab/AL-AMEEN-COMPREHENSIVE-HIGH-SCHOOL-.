-- Al-Ameen Comprehensive High School
-- Initial Seed Data (Classes, Departments, Subjects, Grading Scales, Website Content, 11 Gallery Images, Announcements)
-- Completely idempotent: uses ON CONFLICT DO NOTHING so existing production records are preserved.

INSERT INTO public.classes (id, name, level, sort_order, accepts_admission, is_active) VALUES
  ('cls-jss1', 'JSS1', 'Junior', 1, TRUE, TRUE),
  ('cls-jss2', 'JSS2', 'Junior', 2, TRUE, TRUE),
  ('cls-jss3', 'JSS3', 'Junior', 3, FALSE, TRUE),
  ('cls-ss1', 'SS1', 'Senior', 4, TRUE, TRUE),
  ('cls-ss2', 'SS2', 'Senior', 5, TRUE, TRUE),
  ('cls-ss3', 'SS3', 'Senior', 6, FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.departments (id, name, description, is_active) VALUES
  ('dept-science', 'Science', 'Pure and applied sciences including Physics, Chemistry, Biology, Mathematics, and ICT/Data Processing.', TRUE),
  ('dept-commercial', 'Commercial', 'Business, Financial Accounting, Commerce, Economics, and Quantitative Studies.', TRUE),
  ('dept-arts', 'Arts', 'Humanities, Literature-in-English, Government, History, Islamic Religious Studies, and Languages.', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.subjects (id, code, name, is_active) VALUES
  ('sub-mth', 'MTH', 'Mathematics', TRUE),
  ('sub-eng', 'ENG', 'English Language', TRUE),
  ('sub-bsc', 'BSC', 'Basic Science', TRUE),
  ('sub-bth', 'BTH', 'Basic Technology', TRUE),
  ('sub-sos', 'SOS', 'Social Studies', TRUE),
  ('sub-bst', 'BST', 'Business Studies', TRUE),
  ('sub-cve', 'CVE', 'Civic Education', TRUE),
  ('sub-irs', 'IRS', 'Islamic Religious Studies', TRUE),
  ('sub-yor', 'YOR', 'Yoruba Language', TRUE),
  ('sub-ict', 'ICT', 'Computer Studies / ICT', TRUE),
  ('sub-agr', 'AGR', 'Agricultural Science', TRUE),
  ('sub-dpg', 'DPG', 'Data Processing', TRUE),
  ('sub-phy', 'PHY', 'Physics', TRUE),
  ('sub-chm', 'CHM', 'Chemistry', TRUE),
  ('sub-bio', 'BIO', 'Biology', TRUE),
  ('sub-acc', 'ACC', 'Financial Accounting', TRUE),
  ('sub-com', 'COM', 'Commerce', TRUE),
  ('sub-eco', 'ECO', 'Economics', TRUE),
  ('sub-gov', 'GOV', 'Government', TRUE),
  ('sub-lit', 'LIT', 'Literature-in-English', TRUE)
ON CONFLICT (id) DO NOTHING;

-- Junior class subjects (department_id IS NULL)
INSERT INTO public.class_subjects (id, class_id, department_id, subject_id)
SELECT
  'cs-' || c.id || '-' || s.id,
  c.id,
  NULL,
  s.id
FROM public.classes c
JOIN public.subjects s ON s.id IN (
  'sub-mth','sub-eng','sub-bsc','sub-bth','sub-sos','sub-bst','sub-cve','sub-irs','sub-yor','sub-ict','sub-agr'
)
WHERE c.level = 'Junior'
ON CONFLICT DO NOTHING;

-- Senior class subjects per department
INSERT INTO public.class_subjects (id, class_id, department_id, subject_id)
SELECT
  'cs-' || c.id || '-' || d.id || '-' || s.id,
  c.id,
  d.id,
  s.id
FROM public.classes c
CROSS JOIN public.departments d
JOIN public.subjects s ON (
  (s.id IN ('sub-mth','sub-eng','sub-cve','sub-irs','sub-yor','sub-dpg'))
  OR (d.id = 'dept-science' AND s.id IN ('sub-agr','sub-phy','sub-chm','sub-bio'))
  OR (d.id = 'dept-commercial' AND s.id IN ('sub-acc','sub-com','sub-eco'))
  OR (d.id = 'dept-arts' AND s.id IN ('sub-eco','sub-gov','sub-lit'))
)
WHERE c.level = 'Senior'
ON CONFLICT DO NOTHING;

INSERT INTO public.grading_scales (id, grade, min_score, max_score, remark, sort_order) VALUES
  ('grd-a1', 'A1', 75, 100, 'Excellent', 1),
  ('grd-b2', 'B2', 70, 74, 'Very Good', 2),
  ('grd-b3', 'B3', 65, 69, 'Good', 3),
  ('grd-c4', 'C4', 60, 64, 'Credit', 4),
  ('grd-c5', 'C5', 55, 59, 'Credit', 5),
  ('grd-c6', 'C6', 50, 54, 'Credit', 6),
  ('grd-d7', 'D7', 45, 49, 'Pass', 7),
  ('grd-e8', 'E8', 40, 44, 'Pass', 8),
  ('grd-f9', 'F9', 0, 39, 'Needs Improvement', 9)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.academic_sessions (id, name, start_date, end_date, is_current, is_active, is_closed) VALUES
  ('sess-2026-2027', '2026/2027', NULL, NULL, TRUE, TRUE, FALSE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.academic_terms (id, session_id, name, start_date, end_date, is_current, is_closed) VALUES
  ('term-2627-1', 'sess-2026-2027', 'First Term', NULL, NULL, FALSE, FALSE),
  ('term-2627-2', 'sess-2026-2027', 'Second Term', NULL, NULL, FALSE, FALSE),
  ('term-2627-3', 'sess-2026-2027', 'Third Term', NULL, NULL, FALSE, FALSE)
ON CONFLICT (id) DO NOTHING;

-- All 11 Official School Photographs across the 5 required categories
INSERT INTO public.gallery_images (id, title, description, category, image_url, is_featured) VALUES
  ('gal-admin-block', 'School Administrative Block', 'The green-and-white Administrative Block with arched front veranda, tiled walkway, and school administrative offices.', 'Administrative Block', '/assets/aistudio/32847925_411421969267231_7101994372605935616_n_e1fadeb6.jpg', TRUE),
  ('gal-school-gate', 'Main School Gate & Entrance Compound', 'Students arriving through the gated entrance flanked by the school gatehouse and perimeter classroom buildings.', 'School Buildings and Environment', '/assets/aistudio/33207256_412793532463408_5112272789012742144_n_c9965cc7.jpg', TRUE),
  ('gal-assembly-compound', 'Assembly Ground & Administrative Block Overview', 'Female students in white hijabs and green uniforms gathered on the school assembly ground in front of the Administrative Block.', 'School Buildings and Environment', '/assets/aistudio/33216205_412475765828518_8071485134034960384_n_0513bda4.jpg', TRUE),
  ('gal-assembly-girls', 'Morning Assembly — Girls Formation & Classroom Block', 'Students standing in orderly assembly lines before the classroom block featuring educational wall illustrations.', 'School Activities and Events', '/assets/aistudio/32944418_411421652600596_3748611799130308608_n_8dba0319.jpg', TRUE),
  ('gal-assembly-boys', 'Morning Assembly — Boys Formation', 'Male students in green vests and white shirts lined up on the school compound during morning assembly.', 'School Activities and Events', '/assets/aistudio/33197390_412475795828515_8851175402253582336_n_6f66b7d7.jpg', TRUE),
  ('gal-school-building', 'Main School Building & Green House Parade', 'Two-storey classroom block and school compound during the Al-Ameen inter-house parade at Agbogangan Area, Oyo.', 'School Buildings and Environment', '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg', TRUE),
  ('gal-ict-lab-practical', 'ICT Laboratory Practical Session', 'Students engaged in guided hands-on computer studies at individual workstations inside the Al-Ameen ICT Laboratory.', 'Classrooms and Learning Facilities', '/assets/aistudio/474706407_1872459209828425_4015111645827904537_n_2d7a8c57.jpg', TRUE),
  ('gal-cbt-classroom', 'Data Processing & CBT Examination Class', 'Students completing timed Computer-Based Testing (CBT) and Data Processing exercises under faculty supervision.', 'Classrooms and Learning Facilities', '/assets/aistudio/474744930_1872459179828428_1766095789902425177_n_91f325cd.jpg', TRUE),
  ('gal-stadium-outing', 'Inter-School Cultural & Sports Stadium Outing', 'Al-Ameen students and supervising staff seated in the stadium stands during a civic and extracurricular outing.', 'School Activities and Events', '/assets/aistudio/474889429_1873476743060005_5075269126133314470_n_0c5787a1.jpg', TRUE),
  ('gal-childrens-day', 'Children''s Day Celebration — Al-Ameen Comprehensive High School', 'Students and staff representing Al-Ameen Comprehensive High School, Agbogangan, Oyo during the Children''s Day programme.', 'School Activities and Events', '/assets/aistudio/482216136_629971889638111_4624388583602739601_n_e270fbcc.jpg', TRUE),
  ('gal-school-crest', 'Official School Crest & Emblem', 'Official crest of Al-Ameen Group of Schools, Owode, Oyo showing the crescent and star, open book, pencil, and motto "Knowledge & Creativity".', 'Other School Facilities', '/assets/aistudio/images_3061cf35.jpg', FALSE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.announcements (id, title, summary, body, category, audience, status, publish_date) VALUES
  ('ann-admissions', 'Admissions Open for JSS1, JSS2, SS1, and SS2', 'Prospective parents and guardians may submit admission enquiries for JSS1, JSS2, SS1, and SS2 directly via the school admission enquiry channel.', 'Al-Ameen Comprehensive High School, Agbogangan Area, Oyo is accepting new admission enquiries for JSS1, JSS2, SS1, and SS2. Note that JSS3 and SS3 are non-entry examination classes. Use the Apply for Admission button to reach the School Administration with your class of interest.', 'Admissions', 'public', 'published', '2026-09-01'),
  ('ann-ict-cbt', 'ICT Laboratory & Computer-Based Testing (CBT) Readiness', 'Students across Junior and Senior Secondary classes continue weekly practical ICT and CBT assessments in the school computer laboratory.', 'Our ICT Laboratory supports Data Processing, Microsoft Excel, Database fundamentals, and timed CBT examination practice so students build confidence ahead of external assessments.', 'Academic', 'public', 'published', '2026-10-12'),
  ('ann-facebook-connect', 'Follow Official School Updates on Facebook', 'Visit our verified Facebook page for school event photos, community notices, and celebration highlights.', 'Parents, students, and alumni can stay connected with Al-Ameen Comprehensive High School through our official Facebook page linked in the contact section and website footer.', 'Events', 'public', 'published', '2026-11-05')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.website_content (key, value) VALUES
  ('school_profile', '{"name":"Al-Ameen Comprehensive High School","location":"Agbogangan Area, Oyo, Oyo State, Nigeria","motto":"Knowledge and Creativity","welcome_headline":"Nurturing Disciplined Scholars in Knowledge and Creativity","welcome_message":"Located in the Agbogangan Area of Oyo, Oyo State, Al-Ameen Comprehensive High School provides structured Junior and Senior Secondary education grounded in academic excellence, moral discipline, practical ICT readiness, and creative growth.","hero_image_url":"/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg","hero_image_caption":"Al-Ameen Comprehensive High School main two-storey classroom block and school compound, Agbogangan, Oyo."}'::jsonb),
  ('about_content', '{"history":"Al-Ameen Comprehensive High School serves families across Agbogangan Area and the wider Oyo community, offering a structured six-year secondary curriculum spanning Junior Secondary (JSS1–JSS3) and Senior Secondary (SS1–SS3) across Science, Commercial, and Arts departments.","philosophy":"Our educational philosophy unites rigorous classroom instruction, practical technology literacy, character formation, and respectful discipline so every learner builds lasting competence.","mission":"To deliver accessible, high-standard secondary education that equips students with sound knowledge, moral integrity, and creative problem-solving skills.","vision":"To stand as a trusted centre of secondary learning in Oyo State, producing disciplined, confident, and well-rounded graduates.","values":["Academic Integrity","Discipline & Respect","Practical Creativity","Moral Responsibility"],"academic_standards":"Continuous evaluation combines two 15-mark Continuous Assessments (CA1 and CA2) with a 70-mark termly Examination, supported by Computer-Based Testing (CBT) practice in our ICT laboratory.","discipline_policy":"Students observe neat uniform standards, punctuality, respectful conduct toward peers and staff, and conscientious care for school classrooms and laboratories.","extracurricular":"Inter-house sports parades, civic and Children’s Day celebrations, literary and debating activities, and supervised educational excursions enrich student life beyond classroom walls."}'::jsonb),
  ('management_profiles', '[{"role":"Proprietor","name":"Alhaji Proprietor","qualifications":"Proprietor, Al-Ameen Comprehensive High School","message":"Welcome to Al-Ameen Comprehensive High School, Agbogangan, Oyo. We are committed to fostering academic excellence, sound moral discipline, and creative development in every student.","photo_url":"/assets/aistudio/WhatsApp_Image_2026-07-19_at_1.04.33_PM_17c8bbbd.jpg"},{"role":"Principal","name":"To be updated by School Administration","qualifications":"Academic Head & Chief Administrator","message":"Official Principal biography and portrait can be uploaded directly through the Admin Dashboard under Website Content.","photo_url":""},{"role":"Vice Principal","name":"To be updated by School Administration","qualifications":"Academic Operations & Student Welfare","message":"Official Vice Principal biography and portrait can be uploaded directly through the Admin Dashboard under Website Content.","photo_url":""}]'::jsonb),
  ('facilities', '[{"id":"fac-admin-block","title":"School Administrative Block","description":"Dedicated green-and-white Administrative Block housing leadership, admissions, and academic coordination offices at the heart of the compound.","image_url":"/assets/aistudio/32847925_411421969267231_7101994372605935616_n_e1fadeb6.jpg","category":"Administrative Block"},{"id":"fac-building","title":"Main Classroom Block & Compound","description":"Purpose-built two-storey classroom building and open assembly/parade grounds supporting daily learning and inter-house activities.","image_url":"/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg","category":"School Buildings and Environment"},{"id":"fac-ict","title":"ICT & Computer Laboratory","description":"Dedicated wooden carrel workstations equipped with laptops for Computer Studies, Data Processing, and digital literacy instruction.","image_url":"/assets/aistudio/474706407_1872459209828425_4015111645827904537_n_2d7a8c57.jpg","category":"Classrooms and Learning Facilities"},{"id":"fac-cbt","title":"Data Processing & CBT Testing Room","description":"Structured classroom setup supporting timed Computer-Based Testing (CBT) practice and Data Processing coursework.","image_url":"/assets/aistudio/474744930_1872459179828428_1766095789902425177_n_91f325cd.jpg","category":"Classrooms and Learning Facilities"},{"id":"fac-science","title":"Science Laboratory","description":"Supports practical instruction for Basic Science, Physics, Chemistry, Biology, and Agricultural Science. Official laboratory photograph can be uploaded from the Admin Dashboard.","image_url":"","category":"Other School Facilities"}]'::jsonb),
  ('contact_info', '{"address":"Agbogangan Area, Oyo, Oyo State, Nigeria","phone":"","email":"","whatsapp_number":"","facebook_url":"https://www.facebook.com/profile.php?id=61567707095355","map_url":"https://maps.app.goo.gl/mL9on3KP9MDHkeBa6","map_query":"Agbogangan Area, Oyo, Oyo State, Nigeria"}'::jsonb),
  ('academic_settings', '{"promotion_threshold":50,"show_class_average_on_report":true,"attendance_enabled":true,"ca1_max":15,"ca2_max":15,"exam_max":70}'::jsonb)
ON CONFLICT (key) DO NOTHING;

