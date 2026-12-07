-- Down migration for 045_customer_support.sql (v0.9.4).
DROP TABLE IF EXISTS service_incident_updates;
DROP TABLE IF EXISTS service_incidents;
DROP TABLE IF EXISTS customer_feedback;
DROP TABLE IF EXISTS kb_articles;
