#pragma once
#include <string>
#include <vector>
#include "Json.h"

struct ProjectMetadata {
    std::string project_name = "Untitled Requira Project";
    std::string author = "Author";
    std::string created_datetime;

    Json toJson() const {
        Json j = Json::object();
        j["project_name"] = project_name;
        j["author"] = author;
        j["created_datetime"] = created_datetime;
        return j;
    }
};

struct EquivalentLink {
    std::string id;
    std::string concept_name;

    Json toJson() const {
        Json j = Json::object();
        j["id"] = id;
        j["concept_name"] = concept_name;
        return j;
    }
};

struct Product {
    std::string id;
    std::string product_name;
    std::string product_icon;
    std::string focused_requirement_id;

    Json toJson() const {
        Json j = Json::object();
        j["id"] = id;
        j["product_name"] = product_name;
        j["product_icon"] = product_icon;
        j["focused_requirement_id"] = focused_requirement_id;
        return j;
    }
};

struct Version {
    std::string id;
    std::string product_id;
    std::string version_number = "0.0.0";
    std::string version_name;
    std::string version_description;
    std::string version_icon;
    std::string release_date;

    Json toJson() const {
        Json j = Json::object();
        j["id"] = id;
        j["product_id"] = product_id;
        j["version_number"] = version_number;
        j["version_name"] = version_name;
        j["version_description"] = version_description;
        j["version_icon"] = version_icon;
        j["release_date"] = release_date;
        return j;
    }
};

struct Requirement {
    std::string id;
    std::string color = "#3b82f6";
    std::string parent_id;
    int order = 0;
    std::string product_id;
    std::string equivalent_link_id;
    std::string version_id;
    std::string title;
    std::string content = "[]";
    std::string status = R"({"current":"reference","timestamps":{"draft":"","approved":"","implementing":"","testing":"","completed":"","obsoleted":""}})";

    Json toJson() const {
        Json j = Json::object();
        j["id"] = id;
        j["color"] = color;
        j["parent_id"] = parent_id;
        j["order"] = order;
        j["product_id"] = product_id;
        j["equivalent_link_id"] = equivalent_link_id;
        j["version_id"] = version_id;
        j["title"] = title;

        Json parsedContent = Json::parse(content);
        j["content"] = parsedContent.isArray() ? parsedContent : Json::array();

        Json parsedStatus = Json::parse(status);
        if (parsedStatus.isObject() || parsedStatus.isArray()) {
            j["status"] = parsedStatus;
        } else {
            Json defStatus = Json::object();
            defStatus["current"] = "reference";
            Json ts = Json::object();
            ts["draft"] = "";
            ts["approved"] = "";
            ts["implementing"] = "";
            ts["testing"] = "";
            ts["completed"] = "";
            ts["obsoleted"] = "";
            defStatus["timestamps"] = ts;
            j["status"] = defStatus;
        }
        return j;
    }
};
