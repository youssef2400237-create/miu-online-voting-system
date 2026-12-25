 -- =====================================================================
--  MIU Online Voting System - database schema
--  Target : MySQL 5.7+/8.x and MariaDB 10.4+ (XAMPP compatible), InnoDB
--  Import : phpMyAdmin -> Import -> choose this file
--           (or: mysql -u root < backend/database/schema.sql)
--  Times  : every DATETIME is stored in UTC. The application converts to
--           Africa/Cairo (configurable) only for display.
-- =====================================================================

CREATE DATABASE IF NOT EXISTS `miu_voting`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `miu_voting`;

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `faculties` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name_en`     VARCHAR(190) NOT NULL,
  `name_ar`     VARCHAR(190) NULL,
  `is_active`   TINYINT(1)   NOT NULL DEFAULT 1,
  `sort_order`  SMALLINT     NOT NULL DEFAULT 0,
  `created_at`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_faculties_name_en` (`name_en`),
  KEY `idx_faculties_active_sort` (`is_active`, `sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `clubs` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`        VARCHAR(120) NOT NULL,
  `description` VARCHAR(1000) NULL,
  `logo_path`   VARCHAR(255) NULL,
  `is_active`   TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_clubs_name` (`name`),
  KEY `idx_clubs_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Identity
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `users` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `username`          VARCHAR(30)  NOT NULL,
  `email`             VARCHAR(190) NOT NULL,
  `phone`             VARCHAR(20)  NULL COMMENT 'E.164, NULL only after account removal',
  `student_id`        VARCHAR(20)  NULL COMMENT 'NULL for staff/admin accounts',
  `faculty_id`        INT UNSIGNED NULL,
  `password_hash`     VARCHAR(100) NOT NULL,
  `role`              ENUM('admin','club_manager','student') NOT NULL DEFAULT 'student',
  `avatar_path`       VARCHAR(255) NULL,
  `is_active`         TINYINT(1)   NOT NULL DEFAULT 1,
  `phone_verified_at` DATETIME(3)  NULL,
  `last_login_at`     DATETIME(3)  NULL,
  `password_changed_at` DATETIME(3) NULL,
  `deleted_at`        DATETIME(3)  NULL COMMENT 'soft removal: PII scrubbed, rows kept for vote integrity',
  `created_at`        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_phone` (`phone`),
  UNIQUE KEY `uq_users_student_id` (`student_id`),
  KEY `idx_users_faculty` (`faculty_id`),
  KEY `idx_users_role_active` (`role`, `is_active`),
  CONSTRAINT `fk_users_faculty` FOREIGN KEY (`faculty_id`) REFERENCES `faculties` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `pending_registrations` (
  `id`            CHAR(36)     NOT NULL,
  `username`      VARCHAR(30)  NOT NULL,
  `email`         VARCHAR(190) NOT NULL,
  `phone`         VARCHAR(20)  NOT NULL,
  `student_id`    VARCHAR(20)  NOT NULL,
  `faculty_id`    INT UNSIGNED NOT NULL,
  `password_hash` VARCHAR(100) NOT NULL,
  `created_at`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at`    DATETIME(3)  NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pending_username` (`username`),
  KEY `idx_pending_email` (`email`),
  KEY `idx_pending_phone` (`phone`),
  KEY `idx_pending_student` (`student_id`),
  KEY `idx_pending_expires` (`expires_at`),
  CONSTRAINT `fk_pending_faculty` FOREIGN KEY (`faculty_id`) REFERENCES `faculties` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Server-side sessions behind the JWT cookie. Revoking a row logs the user out.
CREATE TABLE IF NOT EXISTS `auth_sessions` (
  `id`          CHAR(36)     NOT NULL,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `created_at`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at`  DATETIME(3)  NOT NULL,
  `revoked_at`  DATETIME(3)  NULL,
  `ip`          VARCHAR(64)  NULL,
  `user_agent`  VARCHAR(255) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sessions_user` (`user_id`, `revoked_at`),
  KEY `idx_sessions_expires` (`expires_at`),
  CONSTRAINT `fk_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Clubs: subscriptions and managers
-- ---------------------------------------------------------------------

-- The "maximum two clubs per student" rule cannot be expressed by a plain
-- constraint. It is enforced in the service layer inside a transaction that
-- locks the user row (SELECT ... FOR UPDATE) before counting.
CREATE TABLE IF NOT EXISTS `club_subscriptions` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `club_id`    INT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_subscription_user_club` (`user_id`, `club_id`),
  KEY `idx_subscription_club` (`club_id`),
  CONSTRAINT `fk_subscription_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_subscription_club` FOREIGN KEY (`club_id`) REFERENCES `clubs` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `club_managers` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`           BIGINT UNSIGNED NOT NULL,
  `club_id`           INT UNSIGNED NOT NULL,
  `can_create_events` TINYINT(1) NOT NULL DEFAULT 0,
  `can_delegate_vote` TINYINT(1) NOT NULL DEFAULT 0,
  `assigned_by`       BIGINT UNSIGNED NULL,
  `created_at`        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_manager_user_club` (`user_id`, `club_id`),
  KEY `idx_manager_club` (`club_id`),
  CONSTRAINT `fk_manager_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_manager_club` FOREIGN KEY (`club_id`) REFERENCES `clubs` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_manager_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Voting events (university-wide and club events)
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `events` (
  `id`                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_type`             ENUM('university','club') NOT NULL,
  `club_id`                INT UNSIGNED NULL,
  `category`               VARCHAR(60)  NOT NULL DEFAULT 'general',
  `title`                  VARCHAR(160) NOT NULL,
  `description`            TEXT NULL,
  `question`               VARCHAR(300) NOT NULL,
  `cover_image_path`       VARCHAR(255) NULL,
  `start_time`             DATETIME(3)  NOT NULL,
  `end_time`               DATETIME(3)  NOT NULL,
  `status`                 ENUM('draft','published','cancelled','closed','results_published') NOT NULL DEFAULT 'draft',
  `results_policy`         ENUM('manual','auto_on_close') NOT NULL DEFAULT 'manual',
  `eligible_faculty_id`    INT UNSIGNED NULL COMMENT 'optional: restrict voting to one faculty',
  `allow_delegated_voting` TINYINT(1) NOT NULL DEFAULT 0,
  `created_by`             BIGINT UNSIGNED NOT NULL,
  `published_at`           DATETIME(3) NULL,
  `closed_at`              DATETIME(3) NULL,
  `cancelled_at`           DATETIME(3) NULL,
  `results_published_at`   DATETIME(3) NULL,
  `final_total_votes`      INT UNSIGNED NULL COMMENT 'snapshot taken when the event is finalised',
  `final_eligible_voters`  INT UNSIGNED NULL COMMENT 'snapshot taken when the event is finalised',
  `created_at`             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_events_status_window` (`status`, `start_time`, `end_time`),
  KEY `idx_events_type_club` (`event_type`, `club_id`),
  KEY `idx_events_club` (`club_id`),
  KEY `idx_events_creator` (`created_by`),
  KEY `idx_events_faculty` (`eligible_faculty_id`),
  CONSTRAINT `ck_events_window` CHECK (`end_time` > `start_time`),
  CONSTRAINT `ck_events_type_club` CHECK (
    (`event_type` = 'club' AND `club_id` IS NOT NULL) OR
    (`event_type` = 'university' AND `club_id` IS NULL)
  ),
  -- ON UPDATE RESTRICT (not CASCADE): MariaDB refuses a CHECK on a column that has a
  -- cascading referential action. Primary keys are never renumbered, so nothing is lost.
  CONSTRAINT `fk_events_club` FOREIGN KEY (`club_id`) REFERENCES `clubs` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_events_faculty` FOREIGN KEY (`eligible_faculty_id`) REFERENCES `faculties` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT `fk_events_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_options` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_id`    BIGINT UNSIGNED NOT NULL,
  `position`    TINYINT UNSIGNED NOT NULL,
  `title`       VARCHAR(120) NOT NULL,
  `description` VARCHAR(500) NULL,
  `image_path`  VARCHAR(255) NULL,
  `created_at`  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_option_event_position` (`event_id`, `position`),
  -- lets ballots reference (option, event) as one pair so an option can never
  -- be attached to a ballot of a different event
  UNIQUE KEY `uq_option_id_event` (`id`, `event_id`),
  CONSTRAINT `ck_option_position` CHECK (`position` BETWEEN 1 AND 4),
  CONSTRAINT `fk_option_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Final tallies, written exactly once when an event is closed.
CREATE TABLE IF NOT EXISTS `event_results` (
  `event_id`     BIGINT UNSIGNED NOT NULL,
  `option_id`    BIGINT UNSIGNED NOT NULL,
  `vote_count`   INT UNSIGNED NOT NULL,
  `finalized_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`event_id`, `option_id`),
  CONSTRAINT `fk_result_option` FOREIGN KEY (`option_id`, `event_id`) REFERENCES `event_options` (`id`, `event_id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Privacy-aware voting model
--   vote_receipts : WHO voted (one row per voter per event). No option here.
--   ballots       : WHAT was chosen. No user reference, random id, no time.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `vote_receipts` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_id`          BIGINT UNSIGNED NOT NULL,
  `user_id`           BIGINT UNSIGNED NOT NULL,
  `receipt_code`      CHAR(14) NOT NULL,
  `cast_via`          ENUM('self','delegated') NOT NULL DEFAULT 'self',
  `acting_manager_id` BIGINT UNSIGNED NULL,
  `created_at`        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_receipt_event_user` (`event_id`, `user_id`),
  UNIQUE KEY `uq_receipt_code` (`receipt_code`),
  KEY `idx_receipt_user` (`user_id`),
  KEY `idx_receipt_event_time` (`event_id`, `created_at`),
  CONSTRAINT `fk_receipt_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_receipt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT `fk_receipt_manager` FOREIGN KEY (`acting_manager_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ballots` (
  `id`        CHAR(36) NOT NULL,
  `event_id`  BIGINT UNSIGNED NOT NULL,
  `option_id` BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ballot_event_option` (`event_id`, `option_id`),
  CONSTRAINT `fk_ballot_option` FOREIGN KEY (`option_id`, `event_id`) REFERENCES `event_options` (`id`, `event_id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Club competitions (2-4 clubs compete; students vote for one club)
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `competitions` (
  `id`                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `title`                 VARCHAR(160) NOT NULL,
  `description`           TEXT NULL,
  `cover_image_path`      VARCHAR(255) NULL,
  `start_time`            DATETIME(3) NOT NULL,
  `end_time`              DATETIME(3) NOT NULL,
  `status`                ENUM('draft','published','cancelled','closed','results_published') NOT NULL DEFAULT 'draft',
  `results_policy`        ENUM('manual','auto_on_close') NOT NULL DEFAULT 'manual',
  `live_results`          TINYINT(1) NOT NULL DEFAULT 0,
  `created_by`            BIGINT UNSIGNED NOT NULL,
  `published_at`          DATETIME(3) NULL,
  `closed_at`             DATETIME(3) NULL,
  `cancelled_at`          DATETIME(3) NULL,
  `results_published_at`  DATETIME(3) NULL,
  `final_total_votes`     INT UNSIGNED NULL,
  `final_eligible_voters` INT UNSIGNED NULL,
  `created_at`            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at`            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_competitions_status_window` (`status`, `start_time`, `end_time`),
  KEY `idx_competitions_creator` (`created_by`),
  CONSTRAINT `ck_competitions_window` CHECK (`end_time` > `start_time`),
  CONSTRAINT `fk_competitions_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `competition_clubs` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `competition_id` BIGINT UNSIGNED NOT NULL,
  `club_id`        INT UNSIGNED NOT NULL,
  `position`       TINYINT UNSIGNED NOT NULL,
  `image_path`     VARCHAR(255) NULL COMMENT 'optional per-competition image; falls back to the club logo',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_comp_club` (`competition_id`, `club_id`),
  UNIQUE KEY `uq_comp_position` (`competition_id`, `position`),
  KEY `idx_comp_club_club` (`club_id`),
  CONSTRAINT `ck_comp_position` CHECK (`position` BETWEEN 1 AND 4),
  CONSTRAINT `fk_comp_club_competition` FOREIGN KEY (`competition_id`) REFERENCES `competitions` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_comp_club_club` FOREIGN KEY (`club_id`) REFERENCES `clubs` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `competition_results` (
  `competition_id` BIGINT UNSIGNED NOT NULL,
  `club_id`        INT UNSIGNED NOT NULL,
  `vote_count`     INT UNSIGNED NOT NULL,
  `finalized_at`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`competition_id`, `club_id`),
  CONSTRAINT `fk_comp_result_club` FOREIGN KEY (`competition_id`, `club_id`) REFERENCES `competition_clubs` (`competition_id`, `club_id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `competition_vote_receipts` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `competition_id` BIGINT UNSIGNED NOT NULL,
  `user_id`        BIGINT UNSIGNED NOT NULL,
  `receipt_code`   CHAR(14) NOT NULL,
  `created_at`     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_comp_receipt_user` (`competition_id`, `user_id`),
  UNIQUE KEY `uq_comp_receipt_code` (`receipt_code`),
  KEY `idx_comp_receipt_user` (`user_id`),
  CONSTRAINT `fk_comp_receipt_competition` FOREIGN KEY (`competition_id`) REFERENCES `competitions` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_comp_receipt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `competition_ballots` (
  `id`             CHAR(36) NOT NULL,
  `competition_id` BIGINT UNSIGNED NOT NULL,
  `club_id`        INT UNSIGNED NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_comp_ballot_club` (`competition_id`, `club_id`),
  CONSTRAINT `fk_comp_ballot_club` FOREIGN KEY (`competition_id`, `club_id`) REFERENCES `competition_clubs` (`competition_id`, `club_id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- One-time passwords (registration, voting, password change/reset)
--   The code itself is never stored: only HMAC-SHA256(code) is kept.
--   A vote OTP is bound to (user_id, event_id/competition_id, purpose).
--   The selected option is deliberately NOT stored here (ballot privacy).
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `otp_challenges` (
  `id`                       CHAR(36) NOT NULL,
  `purpose`                  ENUM('register','vote','competition_vote','password_change','password_reset') NOT NULL,
  `user_id`                  BIGINT UNSIGNED NULL,
  `pending_registration_id`  CHAR(36) NULL,
  `event_id`                 BIGINT UNSIGNED NULL,
  `competition_id`           BIGINT UNSIGNED NULL,
  `phone`                    VARCHAR(20) NOT NULL,
  `code_hash`                CHAR(64) NOT NULL,
  `payload_hash`             VARCHAR(100) NULL COMMENT 'bcrypt hash of the NEW password for password_change/reset',
  `attempts`                 TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `max_attempts`             TINYINT UNSIGNED NOT NULL DEFAULT 5,
  `created_at`               DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at`               DATETIME(3) NOT NULL,
  `resend_available_at`      DATETIME(3) NOT NULL,
  `consumed_at`              DATETIME(3) NULL,
  `invalidated_at`           DATETIME(3) NULL,
  `request_ip`               VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_otp_user_purpose` (`user_id`, `purpose`, `created_at`),
  KEY `idx_otp_pending` (`pending_registration_id`, `created_at`),
  KEY `idx_otp_phone_time` (`phone`, `created_at`),
  KEY `idx_otp_event` (`event_id`),
  KEY `idx_otp_competition` (`competition_id`),
  KEY `idx_otp_expires` (`expires_at`),
  CONSTRAINT `fk_otp_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_otp_pending` FOREIGN KEY (`pending_registration_id`) REFERENCES `pending_registrations` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_otp_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT `fk_otp_competition` FOREIGN KEY (`competition_id`) REFERENCES `competitions` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Settings and audit trail
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `system_settings` (
  `setting_key`   VARCHAR(80)  NOT NULL,
  `setting_value` VARCHAR(255) NOT NULL,
  `updated_by`    BIGINT UNSIGNED NULL,
  `updated_at`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`setting_key`),
  CONSTRAINT `fk_settings_user` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only, hash-chained audit log. entry_hash = HMAC-SHA256(AUDIT_SECRET, prev_hash || fields).
-- The key lives only in the application's environment, so someone with database access alone
-- cannot recompute the chain. Editing or deleting a historical row breaks every later hash and
-- is detected by GET /api/v1/admin/audit-logs/verify.
-- It never stores passwords, OTPs, tokens or ballot choices.
CREATE TABLE IF NOT EXISTS `admin_audit_logs` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor_user_id` BIGINT UNSIGNED NULL,
  `actor_role`    VARCHAR(20) NOT NULL DEFAULT 'system',
  `action`        VARCHAR(80) NOT NULL,
  `entity_type`   VARCHAR(40) NULL,
  `entity_id`     VARCHAR(40) NULL,
  `details`       TEXT NULL,
  `ip`            VARCHAR(64) NULL,
  `created_at`    DATETIME(3) NOT NULL,
  `prev_hash`     CHAR(64) NOT NULL,
  `entry_hash`    CHAR(64) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_audit_action` (`action`),
  KEY `idx_audit_actor` (`actor_user_id`),
  KEY `idx_audit_entity` (`entity_type`, `entity_id`),
  KEY `idx_audit_created` (`created_at`),
  CONSTRAINT `fk_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`)
    ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Single-row "chain head". Appending an audit entry locks this row (SELECT ... FOR UPDATE)
-- inside the same transaction as the audited action, which serialises the hash chain and
-- lets the verifier detect truncation of the newest entries.
CREATE TABLE IF NOT EXISTS `audit_chain_head` (
  `id`         TINYINT UNSIGNED NOT NULL,
  `last_id`    BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `last_hash`  CHAR(64) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `audit_chain_head` (`id`, `last_id`, `last_hash`)
VALUES (1, 0, '0000000000000000000000000000000000000000000000000000000000000000');
