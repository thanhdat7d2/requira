#pragma once
#include <string>
#include <vector>
#include <optional>
#include "../core/Requirement.h"

struct sqlite3;

class PersistenceService
{
public:
    PersistenceService();
    ~PersistenceService();

    bool init(const std::wstring &workspaceDir);
    void close();

    const std::wstring &getWorkspaceDir() const { return workspaceDir_; }
    std::string getWorkspaceDirUtf8() const;

    // Reset DB and workspace for a new empty project
    bool resetEmptyProject(const std::string &projectName, const std::string &author);

    // Save/Load .requira zip file
    void flushForArchive();
    static bool archiveDirectoryToZip(const std::wstring &workspaceDir, const std::wstring &filePath);
    bool saveToRequiraFile(const std::wstring &filePath);
    bool loadFromRequiraFile(const std::wstring &filePath);

    // Metadata
    ProjectMetadata getMetadata();
    bool updateMetadata(const ProjectMetadata &meta);

    // Equivalent Links
    std::vector<EquivalentLink> getEquivalentLinks();
    bool upsertEquivalentLink(const EquivalentLink &link);
    bool deleteEquivalentLink(const std::string &id);

    // Products
    std::vector<Product> getProducts();
    bool insertProduct(const Product &p);
    bool updateProduct(const Product &p);
    bool deleteProduct(const std::string &id);
    bool reorderProducts(const std::vector<std::string> &orderedIds);

    // Versions
    std::vector<Version> getVersions();
    std::vector<Version> getVersionsByProduct(const std::string &productId);
    bool insertVersion(const Version &v);
    bool updateVersion(const Version &v);
    bool deleteVersion(const std::string &id);

    // Requirements
    std::vector<Requirement> getAllRequirements();
    std::vector<Requirement> getRequirementsByVersion(const std::string &versionId);
    std::optional<Requirement> getRequirementById(const std::string &id);
    bool insertRequirement(const Requirement &r);
    bool updateRequirement(const Requirement &r);
    bool deleteRequirement(const std::string &id);

    // Disk syncing helpers
    void writeRequirementToDisk(const Requirement &r);
    void removeRequirementFromDisk(const std::string &versionId, const std::string &reqId);
    bool cloneRequirementDiskFolder(const std::string &srcVersionId, const std::string &srcReqId,
                                    const std::string &dstVersionId, const std::string &dstReqId);

    // Save base64 file or copy external file into workspace
    std::string saveBase64Media(const std::string &versionId, const std::string &reqId,
                                const std::string &filename, const std::string &base64Data);
    std::string copyExternalMedia(const std::string &versionId, const std::string &reqId,
                                  const std::wstring &sourceFilePath);
    std::string saveBase64Icon(const std::string &filename, const std::string &base64Data);
    std::string copyExternalIcon(const std::wstring &sourceFilePath);

private:
    bool openDb();
    bool createTables();
    void seedInitialDataIfEmpty();

    sqlite3 *db_ = nullptr;
    std::wstring workspaceDir_;
    std::wstring dbPath_;
};
