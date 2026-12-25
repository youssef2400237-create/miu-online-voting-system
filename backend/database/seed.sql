-- =====================================================================
--  MIU Online Voting System - seed data (reference data only)
--  Run AFTER schema.sql. Safe to run more than once.
--  No users, subscriptions, events or votes are created here.
--  The first Admin is created with:  npm run admin:create (see docs).
-- =====================================================================

USE `miu_voting`;

SET NAMES utf8mb4;

-- The eight faculties (exact English names; Arabic names are display translations)
INSERT INTO `faculties` (`name_en`, `name_ar`, `sort_order`) VALUES
  ('Faculty of Engineering Sciences & Arts (Architecture)',
   'كلية العلوم والفنون الهندسية (العمارة)', 1),
  ('Faculty of Computer Science',
   'كلية علوم الحاسب', 2),
  ('Faculty of Al-Alsun and Mass Communication (Al-Alsun)',
   'كلية الألسن والإعلام (الألسن)', 3),
  ('Faculty of Business Administration and International Trade',
   'كلية إدارة الأعمال والتجارة الدولية', 4),
  ('Faculty of Engineering Sciences & Arts (Electronics & Communication)',
   'كلية العلوم والفنون الهندسية (الإلكترونيات والاتصالات)', 5),
  ('Faculty of Oral and Dental Medicine',
   'كلية طب الفم والأسنان', 6),
  ('Faculty of Al-Alsun and Mass Communication (Department of Mass Communication)',
   'كلية الألسن والإعلام (قسم الإعلام)', 7),
  ('Faculty of Pharmacy',
   'كلية الصيدلة', 8)
ON DUPLICATE KEY UPDATE
  `name_ar`    = VALUES(`name_ar`),
  `sort_order` = VALUES(`sort_order`);

-- The nine clubs. Descriptions and logos are filled in later by an Admin.
INSERT INTO `clubs` (`name`) VALUES
  ('El Warsh'),
  ('Dimas'),
  ('Utopia'),
  ('MSP'),
  ('ACBC'),
  ('SMS'),
  ('Citer'),
  ('Sport Club'),
  ('Toners')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`);

-- System settings. Delegated voting is OFF by default.
INSERT INTO `system_settings` (`setting_key`, `setting_value`) VALUES
  ('delegated_voting_enabled', 'false')
ON DUPLICATE KEY UPDATE `setting_key` = `setting_key`;
